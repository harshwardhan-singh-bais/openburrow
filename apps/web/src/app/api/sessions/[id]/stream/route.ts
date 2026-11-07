import { callDaemon } from "@/lib/daemon-bridge";
import type { BusEvent } from "@/types/openburrow";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Server-sent event stream over the daemon bus.
 *
 * The browser cannot dial the daemon's private socket, so the Next server polls
 * `bus.tail` from the client's cursor and forwards each event as SSE. This is a
 * real live stream (the browser uses EventSource and falls back to polling if
 * the connection drops) without exposing a network port on the daemon.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const url = new URL(request.url);
  let cursor = Number(url.searchParams.get("since_seq") ?? 0);
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // already closed by the runtime
        }
      };
      request.signal.addEventListener("abort", close);
      controller.enqueue(encoder.encode("retry: 1500\n\n"));

      let heartbeat = Date.now();
      while (!closed && !request.signal.aborted) {
        try {
          const page = await callDaemon<BusEvent[]>("bus.tail", {
            session: id,
            since_seq: cursor,
            limit: 200,
          });
          if (page.length > 0) {
            for (const event of page) {
              if (closed) break;
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
              if (event.seq > cursor) cursor = event.seq;
            }
          } else if (Date.now() - heartbeat > 10_000) {
            heartbeat = Date.now();
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          }
        } catch (cause) {
          if (closed) break;
          const message = cause instanceof Error ? cause.message : "daemon poll failed";
          controller.enqueue(
            encoder.encode(`event: bridge-error\ndata: ${JSON.stringify({ message })}\n\n`),
          );
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
