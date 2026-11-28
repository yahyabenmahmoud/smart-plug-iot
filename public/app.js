const $ = s => document.querySelector(s);
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const METRICS = { p: ['Puissance', 'W', 0], v: ['Tension', 'V', 1], i: ['Courant', 'A', 2], temp: ['Température', '°C', 1] };
let tarif = 0.25, todayKwh = 0, range = '1h', metric = 'p';

const mkChart = (el, color) => new Chart(el, {
  type: 'line',
  data: { labels: [], datasets: [{ data: [], borderColor: color, backgroundColor: color + '22', fill: true, tension: .3, pointRadius: 0, borderWidth: 2 }] },
  options: { animation: false, responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
    scales: { x: { ticks: { maxTicksLimit: 6 }, grid: { display: false } }, y: { beginAtZero: false, grid: { color: css('--line') } } } }
});
const live = mkChart($('#liveChart'), css('--acc'));
const hist = mkChart($('#histChart'), css('--acc'));
const time = (ts, long) => new Date(ts).toLocaleTimeString('fr-FR', long ? {} : { hour: '2-digit', minute: '2-digit' });

function setRelayUI(on, note) {
  $('#relayBtn').setAttribute('aria-checked', on);
  $('#relayTxt').textContent = on ? 'Prise allumée' : 'Prise éteinte';
  if (note) $('#relayNote').textContent = note;
}
function showMeasure(m) {
  $('#p').textContent = Math.round(m.p);
  $('#v').textContent = m.v.toFixed(1);
  $('#i').textContent = m.i.toFixed(2);
  $('#t').textContent = m.temp.toFixed(1);
  const d = live.data;
  d.labels.push(time(m.ts, true)); d.datasets[0].data.push(Math.round(m.p));
  if (d.labels.length > 60) { d.labels.shift(); d.datasets[0].data.shift(); }
  live.update();
}
function showToday() {
  $('#today').textContent = todayKwh.toFixed(3);
  $('#cost').textContent = (todayKwh * tarif).toFixed(3);
}
function toast(a) {
  const el = Object.assign(document.createElement('div'), { className: 'toast ' + a.level, textContent: a.message });
  $('#toasts').append(el); setTimeout(() => el.remove(), 6000);
}
function alertItem(a) {
  const li = document.createElement('li');
  li.className = a.level;
  li.innerHTML = `${a.message}<small>${new Date(a.ts).toLocaleString('fr-FR')}</small>`;
  return li;
}
async function loadAlerts() {
  const rows = await (await fetch('/api/alerts')).json();
  $('#alerts').replaceChildren(...rows.map(alertItem));
  $('#alertCount').textContent = rows.length ? `${rows.length} récentes` : '';
}
async function loadHistory() {
  const rows = await (await fetch('/api/history?range=' + range)).json();
  const [name, unit, dec] = METRICS[metric];
  hist.data.labels = rows.map(r => range === '7d' ? new Date(r.t).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) + ' ' + time(r.t) : time(r.t));
  hist.data.datasets[0].data = rows.map(r => +r[metric].toFixed(dec));
  hist.options.scales.y.title = { display: true, text: `${name} (${unit})` };
  hist.update();
}

async function init() {
  const s = await (await fetch('/api/state')).json();
  tarif = s.tarif; todayKwh = s.todayKwh;
  $('#source').textContent = s.source === 'mqtt' ? 'Source : MQTT' : 'Source : simulation';
  setRelayUI(s.relay);
  s.recent.forEach(showMeasure);
  showToday(); loadHistory(); loadAlerts();
}

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { $('#conn').textContent = 'En ligne'; $('#conn').className = 'pill on'; };
  ws.onclose = () => { $('#conn').textContent = 'Hors ligne'; $('#conn').className = 'pill off'; setTimeout(connect, 2000); };
  ws.onmessage = ({ data }) => {
    const { type, data: d } = JSON.parse(data);
    if (type === 'measure') { showMeasure(d); setRelayUI(d.relay); fetchToday(); }
    if (type === 'alert') { toast(d); $('#alerts').prepend(alertItem(d)); }
    if (type === 'relay') setRelayUI(d.on, d.reason ? `Dernière action : ${d.reason}` : '');
  };
}
let lastToday = 0;
async function fetchToday() {
  if (Date.now() - lastToday < 10000) return; lastToday = Date.now();
  todayKwh = (await (await fetch('/api/state')).json()).todayKwh; showToday();
}

$('#relayBtn').onclick = () => fetch('/api/relay', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ on: $('#relayBtn').getAttribute('aria-checked') !== 'true' }) });
document.querySelectorAll('#rangeSeg button').forEach(b => b.onclick = () => { range = b.dataset.r; pick('#rangeSeg', b); loadHistory(); });
document.querySelectorAll('#metricSeg button').forEach(b => b.onclick = () => { metric = b.dataset.m; pick('#metricSeg', b); loadHistory(); });
document.querySelectorAll('[data-sim]').forEach(b => b.onclick = () => fetch('/api/simulate', { method: 'POST',
  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: b.dataset.sim }) }));
const pick = (sel, b) => { document.querySelectorAll(sel + ' button').forEach(x => x.classList.toggle('on', x === b)); };
setInterval(loadHistory, 30000);
init(); connect();
