// Minimal Cloudflare Email Routing worker for Check-in inbound receipts.
// Secrets/vars: INBOUND_EMAIL_DOMAIN (optional), INBOUND_EMAIL_WEBHOOK_URL
// (https://<host>/api/v1/hooks/inbound-email), INBOUND_EMAIL_WEBHOOK_SECRET.
// Email Routing catches the whole receipt domain; forward matching `to` as-is.
import PostalMime from "postal-mime";

export default {
  async email(message, env) {
    const recipient = String(message.to || "").trim().toLowerCase();
    const domain = String(env.INBOUND_EMAIL_DOMAIN || recipient.split("@").pop() || "")
      .trim().toLowerCase().replace(/^@+/, "");
    if (!recipient.includes("@") || (domain && !recipient.endsWith("@" + domain))) {
      message.setReject("Unknown recipient");
      return;
    }
    const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
    const mail = await PostalMime.parse(raw);
    const payload = {
      to: recipient,
      from: message.from || "",
      subject: mail.subject || "",
      text: mail.text || "",
      html: mail.html || "",
      messageId: mail.messageId || "",
    };
    const response = await fetch(env.INBOUND_EMAIL_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${env.INBOUND_EMAIL_WEBHOOK_SECRET}`,
      },
      body: JSON.stringify(payload),
    });
    if (response.status === 404) {
      message.setReject("Unknown recipient");
      return;
    }
    if (!response.ok) throw new Error(`inbound webhook failed: ${response.status}`);
  },
};
