"use strict";

function getBearerToken(req) {
  const auth = req.get("authorization") || "";
  const prefix = "Bearer ";
  if (!auth.startsWith(prefix)) return "";
  return auth.slice(prefix.length).trim();
}

function parseBody(req) {
  const raw = req.body;
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return {};
}

exports.nxfloCalendarSync = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed. Use POST." });
  }

  const expectedToken = (process.env.NXFLO_SYNC_TOKEN || "").trim();
  if (expectedToken) {
    const providedToken = getBearerToken(req);
    if (!providedToken || providedToken !== expectedToken) {
      return res.status(401).json({ ok: false, error: "Unauthorized" });
    }
  }

  const body = parseBody(req);
  const client = typeof body.client === "string" ? body.client : "unknown";
  const reason = typeof body.reason === "string" ? body.reason : "manual";

  // TODO: Replace this stub with real sync behavior (queues, pub/sub, jobs).
  return res.status(200).json({
    ok: true,
    message: "Cloud Function sync trigger accepted.",
    client,
    reason,
    receivedAt: new Date().toISOString(),
  });
};
