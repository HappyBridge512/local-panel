import { createApp } from "./app.ts";
import { lifecycle } from "./lifecycle.ts";

const {
  app,
  store,
  paths,
  manager,
  monitor,
  telegram,
  notifications,
  backups,
  backupSchedule,
} = await createApp();
const port = Number(process.env.PORT || store.get("port", 9000));
try {
  lifecycle(app, paths, port, backups);
  await backups.recoverPending();
  await app.listen({ host: process.env.HOST || "0.0.0.0", port });
  store.event("system", "panelStarted");
  await manager.autostart();
  monitor.start();
  await telegram.start();
  notifications.start();
  backupSchedule.start();
  console.log(`Termux Hosting Panel: http://127.0.0.1:${port}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Startup failed");
  await app.close();
  process.exitCode = 1;
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    await app.close();
    process.exit(0);
  });
