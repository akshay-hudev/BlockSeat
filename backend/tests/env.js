// Values read at module load by the waiting room; everything else is passed through loadConfig.
process.env.NODE_ENV = "test";
process.env.QUEUE_PASS_SECRET = "test-queue-pass-secret-0123456789abcdef";
process.env.QUEUE_MAX_ACTIVE_CHECKOUTS = "10000";
delete process.env.REDIS_URL;
