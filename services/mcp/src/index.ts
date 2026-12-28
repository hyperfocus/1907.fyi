import { loadConfig } from './config.js';
import { healthPayload } from './shared/health.js';

const config = loadConfig();
// Each Cloud Run service loads only the code for its own role.
const { createApp } = config.role === 'auth' ? await import('./auth-entry.js') : await import('./resource-entry.js');
const app = createApp(config);
app.listen(config.port, () => {
  console.log(
    JSON.stringify({
      severity: 'INFO',
      message: `1907.fyi MCP ${config.role} service listening`,
      event: 'mcp_service_started',
      startupMs: Math.round(process.uptime() * 1000),
      commit: healthPayload().commit,
      revision: healthPayload().revision,
      port: config.port,
      killSwitch: config.killSwitch,
      writesEnabled: config.writesEnabled,
    }),
  );
});
