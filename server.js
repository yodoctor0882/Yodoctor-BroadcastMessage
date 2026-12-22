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

app.use(express.static(__dirname, { dotfiles: "deny" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024 },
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
      waPhoneNumberId: wa.phoneNumberId,
      waDefaultTemplate: process.env.WA_DEFAULT_TEMPLATE || "",
      waDefaultLang: process.env.WA_DEFAULT_LANG || "en",
    },
  });
});

app.post("/api/config/save", (req, res) => {
  try {
    const b = req.body || {};
    const next = {
      PORT: String(PORT),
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

    const content =
      Object.entries(next)
        .map(([k, v]) => `${k}=${formatEnvValue(v)}`)
        .join("\n") + "\n";

    fs.writeFileSync(ENV_PATH, content, "utf8");
    Object.assign(process.env, next);
    transporters.clear();

    res.json({
      ok: true,
      emailConfigured: Boolean(next.GMAIL_USER && next.GMAIL_APP_PASSWORD),
      whatsappConfigured: Boolean(
        next.WA_PHONE_NUMBER_ID && next.WA_ACCESS_TOKEN,
      ),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/email/verify", async (req, res) => {
  const { user, pass } = getGmailCreds(req.body);
  if (!user || !pass) {
    return res
      .status(400)
      .json({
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
    return res
      .status(400)
      .json({
        ok: false,
        error:
          "Gmail ID or App Password missing. Set them in Settings or .env.",
      });
  }
  if (!to || !subject || !text) {
    return res
      .status(400)
      .json({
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
    if (!phoneNumberId || !accessToken) {
      return res
        .status(400)
        .json({
          ok: false,
          error: "WhatsApp Phone Number ID and Access Token are required.",
        });
    }
    if (!req.file) {
      return res
        .status(400)
        .json({ ok: false, error: "No media file uploaded." });
    }

    try {
      const form = new FormData();
      form.append("messaging_product", "whatsapp");
      form.append("type", req.file.mimetype);
      form.append(
        "file",
        new Blob([req.file.buffer], { type: req.file.mimetype }),
        req.file.originalname,
      );

      const url = `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/media`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form,
      });
      const data = await resp.json();
      if (!resp.ok || !data.id) {
        return res
          .status(resp.status || 400)
          .json({
            ok: false,
            error: data.error?.message || "Meta media upload failed",
          });
      }
      res.json({
        ok: true,
        mediaId: data.id,
        mimeType: req.file.mimetype,
        filename: req.file.originalname,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  },
);

function buildMediaObj(media) {
  if (!media) return null;
  if (media.mediaId) return { id: String(media.mediaId) };
  if (media.link) return { link: String(media.link) };
  return null;
}

app.post("/api/whatsapp/send", async (req, res) => {
  const b = req.body || {};
  const { apiVersion, phoneNumberId, accessToken } = getWaCreds(b);
  const to = String(b.to || "").replace(/\D/g, "");
  const mode = b.mode === "text" ? "text" : "template";

  if (!phoneNumberId || !accessToken) {
    return res
      .status(400)
      .json({
        ok: false,
        error:
          "WhatsApp Phone Number ID or Access Token missing. Set them in Settings or .env.",
      });
  }
  if (!to || to.length < 10) {
    return res
      .status(400)
      .json({
        ok: false,
        error: "Valid recipient WhatsApp number is required.",
      });
  }

  let payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
  };

  if (mode === "template") {
    const templateName = String(
      b.templateName || process.env.WA_DEFAULT_TEMPLATE || "",
    ).trim();
    const languageCode = String(
      b.languageCode || process.env.WA_DEFAULT_LANG || "en",
    ).trim();
    if (!templateName) {
      return res
        .status(400)
        .json({
          ok: false,
          error: "Meta-approved Template Name is required in template mode.",
        });
    }
    const components = [];
    if (b.header && (b.header.mediaId || b.header.link)) {
      const hType = b.header.type === "document" ? "document" : "image";
      const mediaObj = buildMediaObj(b.header);
      if (hType === "document" && b.header.filename) {
        mediaObj.filename = String(b.header.filename);
      }
      components.push({
        type: "header",
        parameters: [{ type: hType, [hType]: mediaObj }],
      });
    }
    const bodyParams = Array.isArray(b.bodyParams)
      ? b.bodyParams.map((v) => String(v ?? "").trim())
      : [];
    if (bodyParams.length) {
      components.push({
        type: "body",
        parameters: bodyParams.map((text) => ({
          type: "text",
          text: text || "-",
        })),
      });
    }
    payload.type = "template";
    payload.template = {
      name: templateName,
      language: { code: languageCode },
      ...(components.length ? { components } : {}),
    };
  } else {
    const text = String(b.text || "").trim();
    const mediaObj = buildMediaObj(b.media);
    if (!text && !mediaObj) {
      return res
        .status(400)
        .json({ ok: false, error: "Message text or media is required." });
    }
    if (mediaObj) {
      const mType = b.media.type === "document" ? "document" : "image";
      if (text) mediaObj.caption = text;
      if (mType === "document" && b.media.filename)
        mediaObj.filename = String(b.media.filename);
      payload.type = mType;
      payload[mType] = mediaObj;
    } else {
      payload.type = "text";
      payload.text = { preview_url: true, body: text };
    }
  }

  try {
    const url = `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`;
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const data = await resp.json();
    if (!resp.ok) {
      return res.status(resp.status || 400).json({
        ok: false,
        error: data.error?.message || "Meta WhatsApp API error",
        code: data.error?.code,
      });
    }
    res.json({ ok: true, messageId: data.messages?.[0]?.id || "" });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// app.listen(PORT, () => {
//   console.log(`YoDoctor Broadcast server running at http://localhost:${PORT}`);
// });

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(
      `YoDoctor Broadcast server running at http://localhost:${PORT}`,
    );
  });
}

module.exports = app;
