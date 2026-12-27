import { createServer, request, type Server } from "node:http";
import { gzipSync } from "node:zlib";

type ProxyOptions = {
  upstreamPort: number;
  sharedLink: boolean;
};

// Include requests made by the worker, which page CDP throttling misses.
// Fixed RTT plus transfer time per response. Only static text is compressed.
export function createPerformanceProxy({ upstreamPort, sharedLink }: ProxyOptions): Server {
  return createServer((req, res) => {
    const url = req.url;
    if (!url?.startsWith("/") || url.startsWith("//")) {
      res.writeHead(400).end();
      return;
    }
    const upstream = request({
      hostname: "127.0.0.1", port: upstreamPort, path: url, method: req.method, headers: req.headers,
    }, async (response) => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of response) chunks.push(chunk as Uint8Array);
      let data = Buffer.concat(chunks);
      const headers = response.headers;
      if (!url.startsWith("/api/") && data.length > 512 && /javascript|text|svg/.test(headers["content-type"] ?? "")) {
        data = gzipSync(data);
        headers["content-encoding"] = "gzip";
      }
      delete headers["transfer-encoding"];
      headers["content-length"] = String(data.length);
      setTimeout(() => {
        res.writeHead(response.statusCode!, headers);
        res.end(data);
      }, 50 + (sharedLink ? 0 : data.length / 625));
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
}
