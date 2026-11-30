describe('Config Environment Validation', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    jest.resetModules();
  });

  afterAll(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it.each(['local', 'dev', 'stg', 'prod'])('should accept valid NODE_ENV=%s', (env) => {
    process.env.NODE_ENV = env;
    const { config } = require('../config');
    expect(config.nodeEnv).toBe(env);
  });

  it.each(['development', 'production', 'staging', 'test', 'qa'])('should reject invalid NODE_ENV=%s', (env) => {
    process.env.NODE_ENV = env;
    expect(() => require('../config')).toThrow(`Invalid NODE_ENV: '${env}'`);
  });
});
