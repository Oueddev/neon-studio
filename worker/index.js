/**
 * Néon Studio — passerelle multi-moteurs.
 * Le navigateur n'appelle que ce Worker. Les clés restent ici, en secrets.
 *
 * Moteurs branchables (variables d'environnement) :
 *   ACESTEP_URL        URL du serveur ACE-Step 1.5 auto-hébergé (ex. https://gpu.exemple.com)
 *   ACESTEP_TOKEN      jeton interne de ce serveur
 *   TREBLO_API_KEY     clé API Treblo (100 crédits par chanson)
 *   MUSICGPT_API_KEY   clé API MusicGPT
 *   DEAPI_API_KEY      clé API deAPI
 *   ORDER_HOOK         (option) URL à appeler pour prévenir sur WhatsApp/Telegram
 *   ALLOWED_ORIGIN     origine autorisée, par défaut le site GitHub Pages
 */

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "GET,POST,OPTIONS"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });

const uid = () => crypto.randomUUID();

/* ---------- quotas : essai 3 jours, plafond quotidien par visiteur ---------- */

async function checkQuota(env, ip) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `q:${ip}:${day}`;
  const used = Number((await env.KV.get(key)) || 0);
  const limit = Number(env.DAILY_LIMIT || 25);
  if (used >= limit) return { ok: false, reason: "limite quotidienne atteinte" };
  await env.KV.put(key, String(used + 1), { expirationTtl: 90000 });
  return { ok: true, used: used + 1, limit };
}

/* ---------- moteurs ---------- */

async function startAceStep(env, order) {
  if (!env.ACESTEP_URL) throw new Error("ACESTEP_URL absent");
  const r = await fetch(env.ACESTEP_URL.replace(/\/$/, "") + "/v1/music/generate", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(env.ACESTEP_TOKEN ? { authorization: "Bearer " + env.ACESTEP_TOKEN } : {})
    },
    body: JSON.stringify({
      caption: order.prompt,
      lyrics: order.lyrics || "",
      audio_duration: Number(order.duration || 120),
      vocal_language: "fr",
      inference_steps: 8
    })
  });
  if (!r.ok) throw new Error("ACE-Step " + r.status);
  const j = await r.json();
  return { provider: "ace-step", taskId: j.job_id || j.task_id || j.id };
}

async function startTreblo(env, order) {
  if (!env.TREBLO_API_KEY) throw new Error("TREBLO_API_KEY absent");
  const r = await fetch("https://api.treblo.com/v1/generations/v3", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + env.TREBLO_API_KEY,
      "idempotency-key": order.id
    },
    body: JSON.stringify({ prompt: order.prompt, lyrics: order.lyrics || undefined })
  });
  if (!r.ok) throw new Error("Treblo " + r.status);
  const j = await r.json();
  return { provider: "treblo", taskId: j.task_id || j.id };
}

async function startMusicGpt(env, order) {
  if (!env.MUSICGPT_API_KEY) throw new Error("MUSICGPT_API_KEY absent");
  const r = await fetch("https://api.musicgpt.com/api/public/v1/MusicAI", {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: env.MUSICGPT_API_KEY },
    body: JSON.stringify({ prompt: order.prompt, lyrics: order.lyrics || "", make_instrumental: false })
  });
  if (!r.ok) throw new Error("MusicGPT " + r.status);
  const j = await r.json();
  return { provider: "musicgpt", taskId: j.conversionId || j.id };
}

async function startDeapi(env, order) {
  if (!env.DEAPI_API_KEY) throw new Error("DEAPI_API_KEY absent");
  const r = await fetch("https://api.deapi.ai/api/v2/audio/music", {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: "Bearer " + env.DEAPI_API_KEY },
    body: JSON.stringify({ model: "AceStep_1_5_XL_Turbo_INT8", prompt: order.prompt, lyrics: order.lyrics || "" })
  });
  if (!r.ok) throw new Error("deAPI " + r.status);
  const j = await r.json();
  return { provider: "deapi", taskId: j.request_id || j.id };
}

const ENGINES = { "ace-step": startAceStep, treblo: startTreblo, musicgpt: startMusicGpt, deapi: startDeapi };

/* Choix du moteur : explicite si activé, sinon ACE-Step, sinon le premier disponible. */
function pickEngine(env, wanted) {
  const available = Object.keys(ENGINES).filter((k) => {
    if (k === "ace-step") return !!env.ACESTEP_URL;
    if (k === "treblo") return !!env.TREBLO_API_KEY;
    if (k === "musicgpt") return !!env.MUSICGPT_API_KEY;
    if (k === "deapi") return !!env.DEAPI_API_KEY;
    return false;
  });
  if (wanted && available.includes(wanted)) return wanted;
  if (available.includes("ace-step")) return "ace-step";
  return available[0] || null;
}

async function poll(env, job) {
  const { provider, taskId } = job;
  if (provider === "ace-step") {
    const r = await fetch(`${env.ACESTEP_URL.replace(/\/$/, "")}/v1/jobs/${taskId}`, {
      headers: env.ACESTEP_TOKEN ? { authorization: "Bearer " + env.ACESTEP_TOKEN } : {}
    });
    const j = await r.json();
    return { status: j.status === "succeeded" ? "done" : j.status === "failed" ? "failed" : "running", audio: j.audio_url || j.url };
  }
  if (provider === "treblo") {
    const r = await fetch(`https://api.treblo.com/v1/generations/${taskId}`, {
      headers: { authorization: "Bearer " + env.TREBLO_API_KEY }
    });
    const j = await r.json();
    const s = (j.status || "").toUpperCase();
    return { status: s === "SUCCESS" ? "done" : s === "FAILED" ? "failed" : "running", audio: j.song_url || j.audio_url };
  }
  return { status: "running" };
}

/* ---------- routes ---------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: JSON_HEADERS });

    if (url.pathname === "/api/providers") {
      return json({
        engines: Object.keys(ENGINES),
        active: pickEngine(env, null)
      });
    }

    if (url.pathname === "/api/generate" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "JSON invalide" }, 400); }

      const { prenom, occasion, style, voix, details, pack, tel } = body || {};
      if (!prenom || !details) return json({ error: "prénom et détails obligatoires" }, 422);

      const ip = request.headers.get("cf-connecting-ip") || "anon";
      if (!env.KV) return json({ error: "KV non configuré" }, 500);
      const q = await checkQuota(env, ip);
      if (!q.ok) return json({ error: q.reason }, 429);

      const id = uid();
      const prompt = [
        `Chanson ${style || "afro-soul"} en français, pour ${occasion || "un évènement"}`,
        `destinée à ${prenom}`,
        voix || "voix féminine",
        "paroles originales, refrain mémorisable, production soignée",
        details
      ].join(". ");

      const order = { id, prenom, occasion, style, voix, details, pack, tel: tel || null, prompt, createdAt: Date.now() };
      const engine = pickEngine(env, body.provider);

      if (!engine) {
        // Aucun moteur branché : la commande est conservée, l'équipe est prévenue.
        await env.KV.put("order:" + id, JSON.stringify({ ...order, status: "pending_manual" }), { expirationTtl: 604800 });
        if (env.ORDER_HOOK) {
          await fetch(env.ORDER_HOOK, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: `Nouvelle commande ${id}\n${prenom} · ${occasion}\n${style} · ${voix}\n${details}\nWhatsApp : ${tel || "non fourni"}` })
          }).catch(() => {});
        }
        return json({ id, status: "pending_manual", engine: null });
      }

      try {
        const started = await ENGINES[engine](env, order);
        await env.KV.put("order:" + id, JSON.stringify({ ...order, ...started, status: "running" }), { expirationTtl: 604800 });
        return json({ id, status: "running", engine });
      } catch (e) {
        await env.KV.put("order:" + id, JSON.stringify({ ...order, status: "failed", error: String(e.message || e) }), { expirationTtl: 604800 });
        return json({ id, status: "failed", error: String(e.message || e) }, 502);
      }
    }

    if (url.pathname.startsWith("/api/job/")) {
      const id = url.pathname.split("/").pop();
      const raw = await env.KV.get("order:" + id);
      if (!raw) return json({ error: "commande inconnue" }, 404);
      const job = JSON.parse(raw);
      if (job.status === "running" && job.taskId) {
        try {
          const p = await poll(env, job);
          job.status = p.status;
          if (p.audio) job.audio = p.audio;
          await env.KV.put("order:" + id, JSON.stringify(job), { expirationTtl: 604800 });
        } catch { /* on réessaiera */ }
      }
      return json({ id, status: job.status, audio: job.audio || null, engine: job.provider || null });
    }

    if (url.pathname.startsWith("/api/admin/")) {
      const token = request.headers.get("x-admin-token") || url.searchParams.get("t");
      if (!env.JOBS_TOKEN || token !== env.JOBS_TOKEN) return json({ error: "non autorise" }, 401);

      if (url.pathname === "/api/admin/orders") {
        const listed = await env.KV.list({ prefix: "order:", limit: 100 });
        const items = [];
        for (const k of listed.keys) {
          const raw = await env.KV.get(k.name);
          if (raw) items.push(JSON.parse(raw));
        }
        items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        return json({ count: items.length, orders: items });
      }

      if (url.pathname === "/api/admin/deliver" && request.method === "POST") {
        let body;
        try { body = await request.json(); } catch { return json({ error: "JSON invalide" }, 400); }
        if (!body.id) return json({ error: "id manquant" }, 422);
        const raw = await env.KV.get("order:" + body.id);
        if (!raw) return json({ error: "commande inconnue" }, 404);
        const job = JSON.parse(raw);
        job.status = body.status || "done";
        if (body.audio) job.audio = body.audio;
        if (body.note) job.note = body.note;
        job.deliveredAt = Date.now();
        await env.KV.put("order:" + body.id, JSON.stringify(job), { expirationTtl: 604800 });
        return json({ ok: true, id: body.id, status: job.status });
      }
      return json({ error: "route admin inconnue" }, 404);
    }

    if (url.pathname === "/") return json({ service: "neon-studio", ok: true });
    return json({ error: "route inconnue" }, 404);
  }
};
