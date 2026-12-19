export function escape(value) {
  return String(value ?? '—').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

export function form(action, label, session, extra = '') {
  return `<form method="post" action="${escape(action)}">
    ${session ? `<input type="hidden" name="csrf" value="${escape(session.csrf)}">` : ''}
    ${extra}<button type="submit">${escape(label)}</button></form>`;
}

export function layout(title, content, { mode, session }) {
  const links = session?.role === 'demo'
    ? '<a href="/customer">Customer view</a><a href="/support">Support console</a>'
    : session?.role === 'operator' ? '<a href="/support">Support console</a>'
      : session ? '<a href="/customer">Customer view</a>' : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} | Checkout Recovery</title><link rel="stylesheet" href="/styles.css"></head>
<body><header><a class="brand" href="/">Checkout Recovery</a><nav>${links}</nav></header>
<main><p class="mode">${mode === 'demo' ? 'Offline demo · Synthetic data' : 'Stripe test mode'}</p>
<h1>${escape(title)}</h1>${content}</main></body></html>`;
}

const labels = {
  repairable: 'Ready to repair', review: 'Needs review', pending: 'Awaiting payment',
  unavailable: 'Unable to verify', resolved: 'Already resolved', granted: 'Access granted',
  duplicate: 'Event already processed'
};
export const statusLabel = status => labels[status] ?? status;

export function queue(items, session) {
  return `<p>Compare checkout payments with the app’s access records.</p>
    <p><a class="button" href="/support">Find missing access</a></p>
    ${items.length ? `<div class="table"><table>
      <thead><tr><th>Account</th><th>Status</th><th>Evidence</th><th>Purchase</th></tr></thead>
      <tbody>${items.map(item => `<tr><td>${escape(item.account.name)}</td>
        <td><span class="status ${escape(item.status)}">${escape(statusLabel(item.status))}</span></td>
        <td>${escape(item.reason)}</td><td><a href="/support/${escape(item.purchase.id)}">Inspect ${escape(item.account.name)}'s purchase</a></td>
      </tr>`).join('')}</tbody></table></div>` : '<p>No purchases yet.</p>'}
    ${session.role === 'demo' ? form('/demo/start', 'Reset demo', session) : ''}`;
}

export function purchaseView(item, history, session, feedback) {
  const id = item.purchase.id;
  return `${feedback ? `<p class="notice" role="status"><strong>${escape(statusLabel(feedback.status))}.</strong> ${escape(feedback.reason ?? '')}</p>` : ''}
    <section class="card"><p class="status ${escape(item.status)}">${escape(statusLabel(item.status))}</p>
    <p>${escape(item.reason)}</p>
    <dl><dt>Checkout Session</dt><dd>${escape(item.purchase.session_id)}</dd>
    <dt>Expected account</dt><dd>${escape(item.account.name)} · ${escape(item.account.id)}</dd>
    <dt>Expected amount</dt><dd>${escape(item.purchase.currency.toUpperCase())} ${(item.purchase.amount / 100).toFixed(2)}</dd>
    <dt>Provider state</dt><dd>${escape(item.payment?.state ?? '—')}</dd>
    <dt>Provider amount</dt><dd>${item.payment?.amount != null ? escape(item.payment.currency?.toUpperCase()) + ' ' + (item.payment.amount / 100).toFixed(2) : '—'}</dd>
    <dt>Grant for this purchase</dt><dd>${item.status === 'resolved' ? '1' : '0'}</dd></dl>
    ${item.status === 'repairable' ? `<h2>Repair preview</h2><p>Grant Pro to ${escape(item.account.name)} for this purchase.</p>
      ${form('/support/' + id + '/repair', 'Apply repair', session)}` : ''}
    ${session.role === 'demo' && item.status === 'resolved' && feedback?.status === 'granted'
      ? form('/support/' + id + '/repair', 'Apply repair again', session) : ''}
    ${session.role === 'demo' ? form('/support/' + id + '/replay', 'Deliver delayed demo webhook', session) : ''}</section>
    <h2>Activity</h2>${history.length ? `<ol>${history.map(entry => `<li>
      <strong>${escape(statusLabel(entry.outcome))}</strong> · ${escape(entry.actor)} · ${escape(entry.occurred_at)}
      <br>${escape(entry.reason)}</li>`).join('')}</ol>` : '<p>No repair activity yet.</p>'}`;
}
