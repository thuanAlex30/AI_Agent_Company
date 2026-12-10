// setup.js — chay truoc moi test agent: env test + DB chung
// Chi PostgreSQL: cau hinh qua PG* (hoac DATABASE_URL), khong con file .db.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-32-ky-tu-cho-ci-du-dai';
process.env.AGENT_INTERNAL_KEY = process.env.AGENT_INTERNAL_KEY || 'test-internal-key-32-ky-tu-cho-ci-du-dai';
process.env.AGENT_PUBLIC_KEY = process.env.AGENT_PUBLIC_KEY || 'test-public-key-32-ky-tu-cho-ci-du-dai-01';
