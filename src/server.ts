// Placeholder Worker for P1. The assets binding serves every other path; this
// handler only runs for the run_worker_first routes (/agents/*, /api/*), which
// the real agent and API routing replace in P2.
export default {
  async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
