const origin = process.env.API_ORIGIN || "http://127.0.0.1:8000";
export default {
  async rewrites() {
    return [
      "dev/athletes",
      "calendar",
      "workflow",
      "coaching",
      "strategy",
      "strategy/:id",
      "weekly-plan",
      "weekly-plan/:id",
      "adjustment",
      "adjustment/signals",
      "adjustment/:id",
      "knowledge",
      "chat",
      "chat/:id",
      "calendar/:id",
      "sync/intervals",
      "sessions",
      "sessions/:id",
      "sessions/:id/feedback",
      "sessions/:id/quality",
      "test-lab",
      "test-lab/results",
      "test-lab/results/:id",
      "test-lab/proposals",
      "test-lab/proposals/:id",
      "cycling/equipment/devices",
    ].map((path) => ({
      source: "/api/" + path,
      destination: origin + "/v1/" + path,
    }));
  },
};
