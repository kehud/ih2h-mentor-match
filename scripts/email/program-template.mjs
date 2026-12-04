import { appUrl } from './password-setup-link.mjs';

const logoUrl = new URL('assets/ih2h-logo.png', appUrl).href;
const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return value.replace(/[&<>"']/g, character => htmlEntities[character]);
}

export const emailParagraph = value => `<p style="margin:0 0 16px">${escapeHtml(value)}</p>`;

export function emailAction(action, setupLink) {
  return `<p style="margin:22px 0;text-align:center"><a href="${escapeHtml(setupLink)}" style="display:inline-block;padding:9.6px 19.2px;font-size:12.8px;line-height:1.65;background:#176b45;color:#fff;border-radius:8px;text-decoration:none;font-weight:bold">${escapeHtml(action)}</a></p>`;
}

export function emailSignature(signature) {
  return `<p style="margin:0"><strong>${escapeHtml(signature[0])}</strong><br>${escapeHtml(signature[1])}<br><span dir="ltr">${escapeHtml(signature[2])}</span></p>`;
}

export function renderProgramEmail({ lang, dir, heading, body }) {
  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body dir="${dir}" style="margin:0;background:#f3f5f4">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f5f4">
<tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="600" align="center" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border:1px solid #dce6df;border-radius:14px">
<tr><td dir="${dir}" align="center" bgcolor="#ffffff" style="padding:24px 20px;border-bottom:1px solid #dce6df">
<img src="${logoUrl}" alt="Israel Heart 2 Heart" width="102" height="102" border="0" style="display:block;margin:0 auto;border:0;outline:none;color:#0053be;font:14px Arial,sans-serif">
<h1 dir="${dir}" style="margin:6px 0 0;color:#0053be;font-family:'Noto Sans Hebrew','Arial Hebrew',Arial,sans-serif;font-size:20.4px;line-height:32.3px;font-weight:700">${escapeHtml(heading)}</h1>
</td></tr>
<tr><td dir="${dir}" align="${dir === 'rtl' ? 'right' : 'left'}" style="padding:24px;color:#20362c;font:16px/1.65 Arial,sans-serif;overflow-wrap:anywhere">
${body}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
}
