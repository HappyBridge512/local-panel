import { networkInterfaces } from "node:os";

// These are candidate LAN URLs, not a claim that the application's bind address
// or the device firewall allows remote connections.
export function projectLanUrls(
  port: number | null,
  interfaces = networkInterfaces(),
) {
  if (!port) return [];
  return [
    ...new Set(
      Object.entries(interfaces)
        .flatMap(([name, addresses]) =>
          (addresses || [])
            .filter(
              (a) =>
                !a.internal &&
                (a.family === "IPv4" ||
                  (a.family === "IPv6" && !/^fe80:/i.test(a.address))),
            )
            .map((a) => ({ name, ...a })),
        )
        .sort((a, b) => {
          const score = (a: {
            name: string;
            family: string;
            address: string;
          }) =>
            (/virtual|vethernet|docker|vbox|wsl|tun|tap|radmin|tailscale/i.test(
              a.name,
            )
              ? -100
              : 0) +
            (a.family === "IPv4" ? 50 : 0) +
            (/^192\.168\./.test(a.address)
              ? 30
              : /^10\./.test(a.address)
                ? 20
                : /^172\.(1[6-9]|2\d|3[01])\./.test(a.address)
                  ? 10
                  : 0);
          return score(b) - score(a);
        })
        .map(
          (a) =>
            `http://${a.family === "IPv6" ? `[${a.address}]` : a.address}:${port}`,
        ),
    ),
  ];
}
