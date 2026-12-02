import request from 'supertest';
import express from 'express';
import crypto from 'crypto';

const mockPrisma = {
  session: {
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
};

jest.mock('../db', () => ({
  prisma: mockPrisma,
  pgPool: { connect: jest.fn() },
}));

import app from '../app';
import { sign, unsign, sessionMiddleware } from '../middlewares/session';

const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-session-secret-key-change-in-production-12345';
const COOKIE_NAME = 'session_token';

describe('API Session Management & Middleware Unit Tests', () => {
  function createSignedCookie(token: string): string {
    const signed = sign(token, SESSION_SECRET);
    return `${COOKIE_NAME}=${encodeURIComponent(signed)}`;
  }

  describe('sign and unsign helpers', () => {
    it('should sign and verify a valid token', () => {
      const signed = sign('abc123', SESSION_SECRET);
      expect(unsign(signed, SESSION_SECRET)).toBe('abc123');
    });

    it('should return false for a tampered or malformed token', () => {
      const signed = sign('abc123', SESSION_SECRET);
      expect(unsign(`${signed}tampered`, SESSION_SECRET)).toBe(false);
      expect(unsign('no-dot-token', SESSION_SECRET)).toBe(false);
    });
  });

  describe('Health Check Route (No Middleware)', () => {
    it('should return status ok and should NOT set a session cookie', async () => {
      const response = await request(app).get('/health');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: 'ok' });
      expect(response.headers['set-cookie']).toBeUndefined();
    });
  });

  describe('Session Middleware Standalone Isolation', () => {
    it('should auto-generate a new session and set a cookie when no cookie is present', async () => {
      const createdId = crypto.randomUUID();
      mockPrisma.session.create.mockImplementation(async ({ data }: any) => ({
        id: createdId,
        session_token: data.session_token,
        expires_at: data.expires_at,
        created_at: new Date(),
        last_active_at: new Date(),
        ip_address: data.ip_address,
        user_agent: data.user_agent,
      }));

      const testApp = express();
      testApp.use(sessionMiddleware);
      testApp.get('/test-middleware', (req, res) => {
        res.json({
          session_id: req.session?.id,
          session_token: req.session?.session_token,
        });
      });

      const response = await request(testApp).get('/test-middleware');

      expect(response.status).toBe(200);
      expect(response.body.session_id).toBe(createdId);
      expect(response.body.session_token).toBeDefined();
      expect(mockPrisma.session.create).toHaveBeenCalledTimes(1);

      const setCookieHeader = response.headers['set-cookie'];
      expect(setCookieHeader).toBeDefined();
      expect(setCookieHeader[0]).toContain(`${COOKIE_NAME}=`);
    });
  });

  describe('Session Route Unit Tests', () => {
    it('should automatically initialize a new session if no cookie is present', async () => {
      const createdId = crypto.randomUUID();
      const now = new Date();
      mockPrisma.session.create.mockImplementation(async ({ data }: any) => ({
        id: createdId,
        session_token: data.session_token,
        expires_at: data.expires_at,
        created_at: now,
        last_active_at: now,
      }));

      const response = await request(app).get('/api/session');

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(createdId);
      expect(response.body).toHaveProperty('expires_at');
      expect(response.body).toHaveProperty('created_at');

      const setCookieHeader = response.headers['set-cookie'];
      expect(setCookieHeader).toBeDefined();
      expect(setCookieHeader[0]).toContain(`${COOKIE_NAME}=`);
    });

    it('should authenticate and slide the session expiration if a valid cookie is present', async () => {
      const sessionId = crypto.randomUUID();
      const rawToken = crypto.randomBytes(32).toString('hex');
      const signedToken = sign(rawToken, SESSION_SECRET);
      const initialExpires = new Date(Date.now() + 60 * 60 * 1000);
      const extendedExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

      mockPrisma.session.findUnique.mockResolvedValue({
        id: sessionId,
        session_token: signedToken,
        expires_at: initialExpires,
        created_at: new Date(),
        last_active_at: new Date(),
      });

      mockPrisma.session.update.mockResolvedValue({
        id: sessionId,
        session_token: signedToken,
        expires_at: extendedExpires,
        created_at: new Date(),
        last_active_at: new Date(),
      });

      const response = await request(app)
        .get('/api/session')
        .set('Cookie', `${COOKIE_NAME}=${encodeURIComponent(signedToken)}`);

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(sessionId);
      expect(mockPrisma.session.update).toHaveBeenCalledTimes(1);

      const resSetCookieHeader = response.headers['set-cookie'];
      expect(resSetCookieHeader).toBeDefined();
      expect(resSetCookieHeader[0]).toContain(`${COOKIE_NAME}=`);
    });

    it('should return 401 Unauthorized if the cookie signature is tampered/invalid', async () => {
      const validToken = crypto.randomBytes(32).toString('hex');
      const signedToken = sign(validToken, SESSION_SECRET);
      const tamperedCookie = `${signedToken}invalid`;

      const response = await request(app)
        .get('/api/session')
        .set('Cookie', `${COOKIE_NAME}=${encodeURIComponent(tamperedCookie)}`);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'Invalid session signature' });
      expect(mockPrisma.session.findUnique).not.toHaveBeenCalled();
    });

    it('should return 401 Unauthorized if the session is valid but not found in the database', async () => {
      mockPrisma.session.findUnique.mockResolvedValue(null);

      const nonExistentToken = crypto.randomBytes(32).toString('hex');
      const signedCookie = createSignedCookie(nonExistentToken);

      const response = await request(app)
        .get('/api/session')
        .set('Cookie', signedCookie);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'Session not found' });
    });

    it('should return 401 Unauthorized and clear the cookie if the session has expired', async () => {
      const expiredTokenRaw = crypto.randomBytes(32).toString('hex');
      const signedToken = sign(expiredTokenRaw, SESSION_SECRET);
      const pastDate = new Date(Date.now() - 60 * 1000);

      mockPrisma.session.findUnique.mockResolvedValue({
        id: crypto.randomUUID(),
        session_token: signedToken,
        expires_at: pastDate,
        created_at: new Date(),
        last_active_at: new Date(),
      });

      const response = await request(app)
        .get('/api/session')
        .set('Cookie', `${COOKIE_NAME}=${encodeURIComponent(signedToken)}`);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'Session expired' });

      const setCookieHeader = response.headers['set-cookie'];
      expect(setCookieHeader).toBeDefined();
      expect(setCookieHeader[0]).toContain(`${COOKIE_NAME}=;`);
      expect(setCookieHeader[0]).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    });
  });
});
