// Kept so a host that still runs `node server.cjs` keeps working. The server lives in server/index.cjs.
require('./server/index.cjs').startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
