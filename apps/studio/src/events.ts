// What happens in Loranze (Blender, the AI, the story, the other panels), as one stream per page. Every part of a
// panel listens to this one connection: the panels are separate pages that share the browser's few connections to
// Loranze (about 6), so a stream each would leave none for requests.
import type { StudioEvent } from "@loranze/core/types";
export type { StudioEvent };

type Listener = (ev: StudioEvent) => void;
const subs = new Set<Listener>();
let es: EventSource | null = null;

/** Hear every event; returns the way to stop. */
export function onEvent(fn: Listener) {
  subs.add(fn);
  if (!es) {
    es = new EventSource("/api/events");
    es.onmessage = (m) => {
      const ev: StudioEvent = JSON.parse(m.data);
      for (const f of [...subs]) f(ev);
    };
  }
  return () => {
    subs.delete(fn);
    if (!subs.size && es) { es.close(); es = null; }
  };
}
