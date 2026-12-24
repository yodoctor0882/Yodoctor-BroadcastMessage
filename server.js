require("dotenv").config();
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const multer = require("multer");
const nodemailer = require("nodemailer");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ENV_PATH = path.join(__dirname, ".env");

app.use(express.json({ limit: "2mb" }));
app.get("/vendor/xlsx.full.min.js", (_req, res) => {
  res.sendFile(
    path.join(__dirname, "node_modules", "xlsx", "dist", "xlsx.full.min.js"),
  );
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/logo.png", (_req, res) => {
  res.sendFile(path.join(__dirname, "logo.png"));
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 16 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const allowedTypes = ["image/jpeg", "image/png", "application/pdf"];

    if (!allowedTypes.includes(file.mimetype)) {
      return cb(new Error("Only JPG, PNG and PDF files are allowed."));
    }

    cb(null, true);
  },
});

const transporters = new Map();

function getGmailCreds(body = {}) {
  const user = String(body.gmailUser || process.env.GMAIL_USER || "").trim();
  const pass = String(
    body.gmailAppPassword || process.env.GMAIL_APP_PASSWORD || "",
  ).replace(/\s+/g, "");
  const fromName = String(
    body.fromName || process.env.GMAIL_FROM_NAME || "YoDoctor",
  ).trim();
  return { user, pass, fromName };
}

function getTransporter(user, pass) {
  const key = crypto
    .createHash("sha256")
    .update(`${user}:${pass}`)
    .digest("hex");
  if (transporters.has(key)) return transporters.get(key);
  const t = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    pool: true,
    maxConnections: 3,
    auth: { user, pass },
  });
  transporters.set(key, t);
  return t;
}

function getWaCreds(body = {}) {
  const apiVersion = String(
    body.apiVersion || process.env.WA_API_VERSION || "v21.0",
  ).trim();
  const phoneNumberId = String(
    body.phoneNumberId || process.env.WA_PHONE_NUMBER_ID || "",
  ).trim();
  const accessToken = String(
    body.accessToken || process.env.WA_ACCESS_TOKEN || "",
  ).trim();
  return { apiVersion, phoneNumberId, accessToken };
}

function formatEnvValue(val) {
  const clean = String(val ?? "").replace(/[\r\n]/g, "");
  return /[\s#"']/.test(clean) ? `"${clean.replace(/"/g, '\\"')}"` : clean;
}

app.get("/api/health", (_req, res) => {
  const gmail = getGmailCreds();
  const wa = getWaCreds();
  res.json({
    ok: true,
    emailConfigured: Boolean(gmail.user && gmail.pass),
    whatsappConfigured: Boolean(wa.phoneNumberId && wa.accessToken),
    defaults: {
      gmailUser: gmail.user,
      gmailFromName: gmail.fromName,
      waApiVersion: wa.apiVersion,
      waDefaultTemplate: process.env.WA_DEFAULT_TEMPLATE || "",
      waDefaultLang: process.env.WA_DEFAULT_LANG || "en",
    },
  });
});

app.post("/api/config/save", (req, res) => {
  const adminToken = process.env.CONFIG_ADMIN_TOKEN;

  if (!adminToken) {
    return res.status(503).json({
      ok: false,
      error: "Configuration admin token is not configured.",
    });
  }

  const suppliedToken = String(req.get("x-admin-token") || "");
  if (!suppliedToken || suppliedToken !== adminToken) {
    return res.status(401).json({
      ok: false,
      error: "Unauthorized configuration request.",
    });
  }

  try {
    const b = req.body || {};
    const next = {
      PORT: String(PORT),
      CONFIG_ADMIN_TOKEN: adminToken,
      GMAIL_USER:
        b.gmailUser !== undefined
          ? String(b.gmailUser).trim()
          : process.env.GMAIL_USER || "",
      GMAIL_APP_PASSWORD: b.gmailAppPassword
        ? String(b.gmailAppPassword).replace(/\s+/g, "")
        : process.env.GMAIL_APP_PASSWORD || "",
      GMAIL_FROM_NAME:
        b.fromName !== undefined
          ? String(b.fromName).trim()
          : process.env.GMAIL_FROM_NAME || "YoDoctor",
      WA_API_VERSION: b.apiVersion
        ? String(b.apiVersion).trim()
        : process.env.WA_API_VERSION || "v21.0",
      WA_PHONE_NUMBER_ID:
        b.phoneNumberId !== undefined
          ? String(b.phoneNumberId).trim()
          : process.env.WA_PHONE_NUMBER_ID || "",
      WA_ACCESS_TOKEN: b.accessToken
        ? String(b.accessToken).trim()
        : process.env.WA_ACCESS_TOKEN || "",
      WA_DEFAULT_TEMPLATE:
        b.waDefaultTemplate !== undefined
          ? String(b.waDefaultTemplate).trim()
          : process.env.WA_DEFAULT_TEMPLATE || "",
      WA_DEFAULT_LANG: b.waDefaultLang
        ? String(b.waDefaultLang).trim()
        : process.env.WA_DEFAULT_LANG || "en",
    };

    if (!/^v\d+\.\d+$/.test(next.WA_API_VERSION)) {
      return res.status(400).json({
        ok: false,
        error: "Invalid WhatsApp API version.",
      });
    }

    const content =
      Object.entries(next)
        .map(([key, value]) => `${key}=${formatEnvValue(value)}`)
        .join("\n") + "\n";

    fs.writeFileSync(ENV_PATH, content, { encoding: "utf8", mode: 0o600 });
    Object.assign(process.env, next);
    transporters.clear();

    return res.json({
      ok: true,
      emailConfigured: Boolean(next.GMAIL_USER && next.GMAIL_APP_PASSWORD),
      whatsappConfigured: Boolean(
        next.WA_PHONE_NUMBER_ID && next.WA_ACCESS_TOKEN,
      ),
    });
  } catch (err) {
    console.error("[CONFIG SAVE ERROR]", {
      message: err.message,
      code: err.code,
    });

    return res.status(500).json({
      ok: false,
      error: "Unable to save configuration.",
    });
  }
});

app.post("/api/email/verify", async (req, res) => {
  const { user, pass } = getGmailCreds(req.body);
  if (!user || !pass) {
    return res.status(400).json({
      ok: false,
      error: "Gmail ID and 16-character App Password are required.",
    });
  }
  try {
    const transporter = getTransporter(user, pass);
    await transporter.verify();
    res.json({ ok: true, user });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

function escHtml(v) {
  return String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}

function buildBrandedEmailHtml({ subject, text, hasLogo }) {
  const paras = String(text || "")
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .filter(Boolean)
    .map((p) => {
      const linked = escHtml(p).replace(
        /(https?:\/\/[^\s<]+)/g,
        (u) =>
          `<a href="${u}" style="color:#116ea7;text-decoration:underline">${u}</a>`,
      );
      return `<p style="margin:0 0 14px;color:#1e3346;font-size:15px;line-height:1.6">${linked.replace(/\r?\n/g, "<br>")}</p>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html><body style="margin:0;padding:24px 12px;background:#f4f8fc;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #d6e3ef;border-radius:14px;overflow:hidden">
  <tr><td style="padding:18px 24px;border-bottom:1px solid #e6eff7;background:#ffffff">
    ${hasLogo ? '<img src="cid:yodoctor-logo" alt="YoDoctor" style="height:40px;width:auto;display:block">' : '<strong style="font-size:20px;color:#116ea7">YoDoctor</strong>'}
  </td></tr>
  <tr><td style="padding:24px">
    <h2 style="margin:0 0 16px;font-size:19px;line-height:1.3;color:#0f2233">${escHtml(subject)}</h2>
    ${paras}
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:20px"><tr>
      <td style="padding-right:10px;padding-bottom:8px"><a href="https://www.yodoctor.in/" style="display:inline-block;background:#116ea7;color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:11px 18px;border-radius:8px">Visit YoDoctor Web</a></td>
      <td style="padding-bottom:8px"><a href="https://play.google.com/store/apps/details?id=com.yodoctor.app" style="display:inline-block;background:#128c4a;color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:11px 18px;border-radius:8px">Download YoDoctor App</a></td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:14px 24px;background:#eef5fb;color:#4f6274;font-size:12px">
    YoDoctor · Transforming the future of healthcare · <a href="https://www.yodoctor.in/" style="color:#116ea7;text-decoration:none">yodoctor.in</a>
  </td></tr>
</table>
</body></html>`;
}

app.post("/api/email/send", upload.single("attachment"), async (req, res) => {
  const b = req.body || {};
  const { to, subject, text, emailMode } = b;
  const { user, pass, fromName } = getGmailCreds(b);

  if (!user || !pass) {
    return res.status(400).json({
      ok: false,
      error: "Gmail ID or App Password missing. Set them in Settings or .env.",
    });
  }
  if (!to || !subject || !text) {
    return res.status(400).json({
      ok: false,
      error: "Recipient email, subject, and message text are required.",
    });
  }

  try {
    const transporter = getTransporter(user, pass);
    const isHtml = emailMode === "html";
    const logoPath = path.join(__dirname, "logo.png");
    const hasLogo = isHtml && fs.existsSync(logoPath);
    const attachments = [];
    if (req.file) {
      attachments.push({
        filename: req.file.originalname,
        content: req.file.buffer,
        contentType: req.file.mimetype,
      });
    }
    if (hasLogo) {
      attachments.push({
        filename: "yodoctor-logo.png",
        path: logoPath,
        cid: "yodoctor-logo",
      });
    }

    const mailOptions = {
      from: fromName ? `"${fromName.replace(/"/g, "")}" <${user}>` : user,
      to: String(to).trim(),
      subject: String(subject),
      text: String(text),
      ...(isHtml
        ? { html: buildBrandedEmailHtml({ subject, text, hasLogo }) }
        : {}),
      ...(attachments.length ? { attachments } : {}),
    };

    const info = await transporter.sendMail(mailOptions);
    res.json({ ok: true, messageId: info.messageId });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post(
  "/api/whatsapp/upload-media",
  upload.single("file"),
  async (req, res) => {
    const { apiVersion, phoneNumberId, accessToken } = getWaCreds(req.body);

    if (!/^v\d+\.\d+$/.test(apiVersion)) {
      return res.status(400).json({
        ok: false,
        error: "Invalid WhatsApp API version.",
      });
    }

    if (!phoneNumberId || !accessToken) {
      return res.status(400).json({
        ok: false,
        error: "WhatsApp Phone Number ID and Access Token are required.",
      });
    }

    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: "No media file uploaded.",
      });
    }

    try {
      const form = new FormData();
      form.append("messaging_product", "whatsapp");
      form.append("type", req.file.mimetype);
      form.append(
        "file",
        new Blob([req.file.buffer], { type: req.file.mimetype }),
        path.basename(req.file.originalname),
      );

      const url =
        `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/` +
        `${encodeURIComponent(phoneNumberId)}/media`;

      const resp = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: form,
        signal: AbortSignal.timeout(30000),
      });

      const responseText = await resp.text();
      let data = {};

      try {
        data = responseText ? JSON.parse(responseText) : {};
      } catch {
        console.error("[WhatsApp Media] Non-JSON response from Meta.");
        return res.status(502).json({
          ok: false,
          error: "Invalid response received from Meta media API.",
        });
      }

      if (!resp.ok || !data.id) {
        console.error("[WhatsApp Media API Error]", {
          status: resp.status,
          code: data.error?.code,
          message: data.error?.message,
        });

        return res.status(resp.status || 502).json({
          ok: false,
          error: data.error?.message || "Meta media upload failed.",
          code: data.error?.code,
        });
      }

      return res.json({
        ok: true,
        mediaId: data.id,
        mimeType: req.file.mimetype,
        filename: path.basename(req.file.originalname),
      });
    } catch (err) {
      console.error("[WHATSAPP MEDIA UPLOAD ERROR]", {
        message: err.message,
        cause: err.cause?.message,
        code: err.cause?.code,
      });

      return res.status(502).json({
        ok: false,
        error: "Unable to connect to WhatsApp Meta media API.",
        details: err.cause?.message || err.message,
        code: err.cause?.code || null,
      });
    }
  },
);

function buildMediaObj(media) {
  if (!media || typeof media !== "object") return null;

  if (media.mediaId) {
    return { id: String(media.mediaId).trim() };
  }

  if (media.link) {
    try {
      const mediaUrl = new URL(String(media.link).trim());
      if (mediaUrl.protocol !== "https:") return null;
      return { link: mediaUrl.toString() };
    } catch {
      return null;
    }
  }

  return null;
}

app.post("/api/whatsapp/send", async (req, res) => {
  const b = req.body || {};
  const { apiVersion, phoneNumberId, accessToken } = getWaCreds(b);
  const to = String(b.to || "").replace(/\D/g, "");
  const mode = b.mode === "text" ? "text" : "template";

  if (!/^v\d+\.\d+$/.test(apiVersion)) {
    return res.status(400).json({
      ok: false,
      error: "Invalid WhatsApp API version.",
    });
  }

  if (!phoneNumberId || !accessToken) {
    return res.status(400).json({
      ok: false,
      error:
        "WhatsApp Phone Number ID or Access Token missing. Set them in Settings or .env.",
    });
  }

  if (!/^[1-9]\d{9,14}$/.test(to)) {
    return res.status(400).json({
      ok: false,
      error: "Enter a valid WhatsApp number with country code.",
    });
  }

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
  };

  if (mode === "template") {
    const templateName = String(
      b.templateName || process.env.WA_DEFAULT_TEMPLATE || "",
    ).trim();
    const languageCode = String(
      b.languageCode || process.env.WA_DEFAULT_LANG || "",
    ).trim();

    if (!/^[a-z0-9_]+$/.test(templateName)) {
      return res.status(400).json({
        ok: false,
        error: "Valid Meta template name is required.",
      });
    }

    if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(languageCode)) {
      return res.status(400).json({
        ok: false,
        error: "Valid template language code is required.",
      });
    }

    const components = [];

    if (b.header) {
      const headerType = b.header.type === "document" ? "document" : "image";
      const headerMedia = buildMediaObj(b.header);

      if (!headerMedia) {
        return res.status(400).json({
          ok: false,
          error:
            "Valid HTTPS header media link or uploaded media ID is required.",
        });
      }

      if (headerType === "document" && b.header.filename) {
        headerMedia.filename = path.basename(String(b.header.filename));
      }

      components.push({
        type: "header",
        parameters: [
          {
            type: headerType,
            [headerType]: headerMedia,
          },
        ],
      });
    }

    const bodyParams = Array.isArray(b.bodyParams)
      ? b.bodyParams.map((value) => String(value ?? "").trim())
      : [];

    if (bodyParams.some((value) => !value)) {
      return res.status(400).json({
        ok: false,
        error: "Template body parameters cannot be empty.",
      });
    }

    if (bodyParams.length > 10) {
      return res.status(400).json({
        ok: false,
        error: "Too many template body parameters.",
      });
    }

    if (bodyParams.length > 0) {
      components.push({
        type: "body",
        parameters: bodyParams.map((value) => ({
          type: "text",
          text: value,
        })),
      });
    }

    // ===== ADD DEBUG CODE HERE =====

    console.log("========== WHATSAPP TEMPLATE DEBUG ==========");

    console.log("Template Name:", templateName);
    console.log("Language:", languageCode);
    console.log("Body Parameters:", bodyParams);
    console.log("Body Parameter Count:", bodyParams.length);

    console.log("Complete Components:", JSON.stringify(components, null, 2));

    console.log("=============================================");

    payload.type = "template";
    payload.template = {
      name: templateName,
      language: { code: languageCode },
      ...(components.length ? { components } : {}),
    };
  } else {
    const messageText = String(b.text || "").trim();
    const media = buildMediaObj(b.media);

    if (!messageText && !media) {
      return res.status(400).json({
        ok: false,
        error: "Message text or media is required.",
      });
    }

    if (media) {
      const mediaType = b.media.type === "document" ? "document" : "image";

      if (messageText) media.caption = messageText;

      if (mediaType === "document" && b.media.filename) {
        media.filename = path.basename(String(b.media.filename));
      }

      payload.type = mediaType;
      payload[mediaType] = media;
    } else {
      payload.type = "text";
      payload.text = {
        preview_url: true,
        body: messageText,
      };
    }
  }

  try {
    const url =
      `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/` +
      `${encodeURIComponent(phoneNumberId)}/messages`;

    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });

    const responseText = await resp.text();
    let data = {};

    try {
      data = responseText ? JSON.parse(responseText) : {};
    } catch {
      console.error("[WhatsApp] Meta returned a non-JSON response.");
      return res.status(502).json({
        ok: false,
        error: "Invalid response received from Meta API.",
      });
    }

    if (!resp.ok) {
      console.error("[WhatsApp API Error]", {
        status: resp.status,
        code: data.error?.code,
        type: data.error?.type,
        message: data.error?.message,
        fbtrace_id: data.error?.fbtrace_id,
      });

      return res.status(resp.status || 502).json({
        ok: false,
        error: data.error?.message || "Meta WhatsApp API error.",
        code: data.error?.code,
        type: data.error?.type,
      });
    }

    const messageId = data.messages?.[0]?.id || "";

    console.log("[WhatsApp Accepted]", {
      messageId,
      recipient: to,
      timestamp: new Date().toISOString(),
    });

    return res.json({
      ok: true,
      messageId,
      status: "accepted_by_meta",
    });
  } catch (err) {
    console.error("[WHATSAPP SEND ERROR]", {
      message: err.message,
      cause: err.cause?.message,
      code: err.cause?.code,
      name: err.name,
    });

    return res.status(502).json({
      ok: false,
      error: "Unable to connect to WhatsApp Meta API.",
      details: err.cause?.message || err.message,
      code: err.cause?.code || null,
    });
  }
});

// Handle upload/parser errors without exposing internal stack traces.
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return res.status(status).json({
      ok: false,
      error:
        err.code === "LIMIT_FILE_SIZE"
          ? "File is too large. Maximum allowed size is 16 MB."
          : err.message,
    });
  }

  if (err) {
    console.error("[REQUEST ERROR]", {
      message: err.message,
      code: err.code,
    });

    return res.status(400).json({
      ok: false,
      error: err.message || "Invalid request.",
    });
  }

  return res.status(404).json({
    ok: false,
    error: "Not found.",
  });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(
      `YoDoctor Broadcast server running at http://localhost:${PORT}`,
    );
  });
}

module.exports = app;
