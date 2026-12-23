// The attendance history screen, used by the employee app and the admin page.
// historyView(container, load): load(month | null) resolves to the server's month data.
import { dayMonth, monthYear, weekdayDate } from './dates.js';

const STATUS = {
  present: ['حضور', 'ok'],
  corrected: ['تصحيح من المسؤول', 'ok'],
  absent: ['غياب', 'bad'],
  leave: ['إجازة', 'leave'],
  holiday: ['عطلة رسمية', 'off'],
  off: ['عطلة أسبوعية', 'off'],
  flexible: ['وردية مرنة', 'off'],
  waiting: ['لا حركات بعد', 'off'],
  unscheduled: ['بلا وردية', 'off'],
};
// The program's own leave types, in Arabic. Any other name is shown as the admin wrote it.
const LEAVE = { sick: 'مرضية', vacation: 'سنوية', other: 'أخرى' };
const KIND = { in: 'دخول', out: 'خروج' };

function el(tag, cls, ...children) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...children.filter((c) => c !== null && c !== undefined));
  return e;
}
const minutes = (n) => (n < 60 ? `${n} ${n >= 3 && n <= 10 ? 'دقائق' : 'دقيقة'}` : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')} ساعة`);

export function shiftMonth(month, by) {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + m - 1 + by;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

function totalsRow(t) {
  const item = (label, count, cls, detail) => el('div', `h-total ${count ? cls : ''}`, el('b', '', String(count)), el('span', '', label), detail && count ? el('small', '', detail) : null);
  return el('div', 'h-totals',
    item('حضور', t.present, 'ok'),
    item('غياب', t.absent, 'bad'),
    item('إجازة', t.leave, 'leave'),
    item('تأخر', t.late, 'warn', minutes(t.lateMin)),
    item('خروج مبكر', t.early, 'warn', minutes(t.earlyMin)),
    item('بصمة ناقصة', t.missing, 'warn'));
}

function dayCard(d) {
  const [text, cls] = STATUS[d.status] ?? [d.status, 'off'];
  const notes = [
    d.lateMin ? `تأخر ${minutes(d.lateMin)}` : '',
    d.earlyMin ? `خروج مبكر ${minutes(d.earlyMin)}` : '',
    d.outsideShift ? 'بصمة خارج أوقات الوردية' : '',
    d.noIn && !d.outsideShift ? 'بلا بصمة دخول' : '',
    d.noOut && !d.outsideShift ? 'بلا بصمة خروج' : '',
  ].filter(Boolean);
  const leave = d.leaveName && d.status === 'leave' ? el('bdi', '', LEAVE[d.leaveName.toLowerCase()] ?? d.leaveName) : null;
  return el('li', `h-day ${cls}`,
    el('div', 'h-head',
      el('span', 'h-date', weekdayDate(d.date)),
      d.shift ? el('bdi', 'h-shift', d.shift) : null,
      el('span', `h-status ${cls}`, text, leave ? ' ' : '', leave)),
    d.punches.length
      ? el('ul', 'h-punches', ...d.punches.map((p) => el('li', '',
          el('b', '', p.time), ` ${KIND[p.kind] ?? 'بصمة'} `, // the space keeps the last letter from joining the tag
          p.source === 'manual' ? el('span', 'h-tag manual', 'إدخال يدوي') : null,
          p.source === 'app' ? el('span', 'h-tag', 'من التطبيق') : null)))
      : null,
    notes.length ? el('div', 'h-notes', ...notes.map((n) => el('span', '', n))) : null);
}

export function historyView(container, load) {
  let month = null;
  let data = null;
  let request = 0;

  const prev = el('button', 'h-nav', '›');
  const next = el('button', 'h-nav', '‹');
  prev.type = next.type = 'button';
  prev.dir = next.dir = 'ltr'; // in right-to-left text the browser would mirror the arrows
  prev.setAttribute('aria-label', 'الشهر السابق');
  next.setAttribute('aria-label', 'الشهر التالي');
  const title = el('h2', 'h-month', '…');
  const body = el('div', 'h-body');
  container.classList.add('history');
  container.replaceChildren(el('div', 'h-bar', prev, title, next), body);

  async function open(m) {
    const mine = ++request;
    prev.disabled = next.disabled = true;
    container.setAttribute('aria-busy', 'true');
    if (m) title.textContent = monthYear(m);
    try {
      const d = await load(m);
      if (mine !== request) return;
      data = d;
      month = d.month;
      render();
    } catch (err) {
      if (mine !== request) return;
      const retry = el('button', 'h-retry', 'حاول مرة أخرى');
      retry.type = 'button';
      retry.addEventListener('click', () => open(m));
      body.replaceChildren(el('p', 'h-empty', err.message), retry);
      // Still allow going to another month after a failure.
      if (data && m) {
        month = m;
        prev.disabled = month <= data.firstMonth;
        next.disabled = month >= data.lastMonth;
      }
    } finally {
      if (mine === request) container.removeAttribute('aria-busy');
    }
  }

  function render() {
    title.textContent = monthYear(month);
    prev.disabled = month <= data.firstMonth;
    next.disabled = month >= data.lastMonth;
    const source = !data.updatedAt
      ? 'تظهر حركات التطبيق فقط، لأن قاعدة بيانات برنامج الدوام غير موصولة.'
      : !data.known
        ? 'رقم الموظف غير موجود في برنامج الدوام بعد، لذلك تظهر حركات التطبيق فقط.'
        : `آخر قراءة من برنامج الدوام: ${dayMonth(data.updatedAt)}، ${data.updatedAt.slice(11, 16)}`;
    body.replaceChildren(
      totalsRow(data.totals),
      data.days.length ? el('ul', 'h-days', ...data.days.map(dayCard)) : el('p', 'h-empty', 'لا توجد حركات في هذا الشهر.'),
      el('p', 'h-source', source));
  }

  prev.addEventListener('click', () => open(shiftMonth(month, -1)));
  next.addEventListener('click', () => open(shiftMonth(month, 1)));
  open(null);
}
