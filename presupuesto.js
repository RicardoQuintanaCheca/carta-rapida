// ============================================================
// Carta Rápida desde un presupuesto de Kartia
// El cliente llega desde el visor 3D de su propuesta (studio.kartia.es/3d/<código>).
// Aquí se leen los datos de esa propuesta (formato, sistema, color de la tapa y logo)
// servidor a servidor: el visor no se toca y el navegador no necesita permisos extra.
// ============================================================
const STUDIO = (process.env.KARTIA_STUDIO_URL || 'https://studio.kartia.es').replace(/\/$/, '');
const CODIGO_OK = /^[A-Za-z0-9_-]{16,40}$/;
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map(); // código -> { t, datos | null }

// El nombre del cliente que guarda el visor a veces es el nombre de un archivo
// («B8657177 E1e9 4a99 … Cliche Transparente»): eso no se enseña como nombre del restaurante.
function nombreLimpio(n) {
  const s = String(n || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 60 || /^cliente$/i.test(s)) return '';
  if (/\d{4,}|[0-9a-f]{6,}|\b(clich[eé]|transparente|propuesta|mockup|pdf|png|jpe?g)\b/i.test(s)) return '';
  const conDigitos = s.split(' ').filter(p => /\d/.test(p)).length;
  if (conDigitos > 1) return '';
  return s;
}

// Formato de las hojas que lleva su portamenú
function formatoDe(p) {
  if (p.formato === 'slim') return 'slim';
  if (p.formato === 'cuadrado') return 'cuadrado';
  if (p.sistema === 'elastico' || p.sistema === 'bolsillo') return 'elastico';
  return 'a4';
}
const HOJA = {
  a4: 'Hojas A4 · 21 × 29,7 cm',
  slim: 'Hojas A4 slim · 14 × 29,7 cm',
  cuadrado: 'Hojas cuadradas · 21 × 21 cm',
  elastico: 'Cuadernillo A4 · hojas A3 dobladas'
};

const hex = rgb => Array.isArray(rgb) && rgb.length === 3 && rgb.every(v => Number.isFinite(v))
  ? '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('') : null;

async function propuesta(codigo) {
  if (!CODIGO_OK.test(String(codigo || ''))) return null;
  const c = cache.get(codigo);
  if (c && Date.now() - c.t < CACHE_MS) return c.datos;
  let datos = null;
  try {
    const r = await fetch(`${STUDIO}/api/3d/${codigo}`, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
    if (r.ok) {
      const p = await r.json();
      if (p && p.codigo === codigo) {
        const formato = formatoDe(p);
        datos = {
          codigo,
          nombre: nombreLimpio(p.cliente),
          formato,
          hoja: HOJA[formato],
          sistema: String(p.sistema || ''),
          sistemaNombre: String(p.sistemaNombre || '').slice(0, 40),
          material: String(p.etiqueta || p.familia || '').slice(0, 60),
          color: hex(p.tintaRgb) && p.acabado === 'tinta' ? hex(p.tintaRgb) : (hex(p.rgb) || '#2B2B2B'),
          logo: !!p.logo,
          visor: `${STUDIO}/3d/${codigo}`
        };
      }
    }
  } catch (e) { console.warn('[PRESUPUESTO] no se pudo leer la propuesta:', e.message); }
  cache.set(codigo, { t: Date.now(), datos });
  return datos;
}

function crearRutas(app, { enviarCorreo, plantilla, evento, esAdmin = () => false }) {
  const path = require('path');
  const PAGINA = path.join(__dirname, 'paginas', 'presupuesto.html');

  // La página: dirección privada, solo con el enlace del presupuesto. Nunca en buscadores.
  app.get('/presupuesto/:codigo', (req, res) => {
    if (!CODIGO_OK.test(req.params.codigo)) return res.redirect(302, '/');
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer' }).sendFile(PAGINA);
  });

  app.get('/api/presupuesto/:codigo', async (req, res) => {
    const d = await propuesta(req.params.codigo);
    res.set('Cache-Control', 'no-store');
    if (!d) return res.status(404).json({ ok: false });
    const prueba = esAdmin(req);
    if (!prueba) evento && evento('presupuesto_visita', d.formato);
    res.json({ ok: true, ...d, ...(prueba ? { prueba: true } : {}) });
  });

  // El logo de la tapa (silueta blanca en PNG). Se sirve desde aquí para poder pasarlo a tinta oscura en el navegador.
  app.get('/api/presupuesto/:codigo/logo.png', async (req, res) => {
    const d = await propuesta(req.params.codigo);
    if (!d || !d.logo) return res.status(404).end();
    try {
      const r = await fetch(`${STUDIO}/api/3d/${d.codigo}/logo.png`, { signal: AbortSignal.timeout(8000) });
      const tipo = r.headers.get('content-type') || '';
      if (!r.ok || !/^image\/png/.test(tipo)) return res.status(404).end();
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 3 * 1024 * 1024) return res.status(404).end();
      res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' }).send(buf);
    } catch (e) { res.status(404).end(); }
  });

  // Aviso a Kartia, una vez por propuesta: un cliente ha hecho su carta desde el presupuesto
  const AVISO = (process.env.AVISO_PRESUPUESTO || process.env.AVISO_FALLOS || 'tienda.kartia@gmail.com').split(',').map(e => e.trim()).filter(Boolean);
  function avisarUso(d, carta) {
    const quien = String(carta.nombre_restaurante || d.nombre || '').replace(/[<>&]/g, ' ').trim() || 'Un cliente (la carta no tenía nombre)';
    const platos = carta.secciones.reduce((n, s) => n + s.platos.length, 0);
    const texto = `${quien} ha usado Carta Rápida desde su presupuesto. Ha hecho su carta (${platos} platos) en formato ${d.hoja.toLowerCase()}.`;
    for (const para of AVISO) enviarCorreo({
      para, asunto: `${quien} ha usado Carta Rápida`,
      html: plantilla({ titulo: `${quien} ha usado Carta Rápida`, texto, boton: 'Ver su propuesta 3D', enlace: d.visor }),
      texto: `${texto}\nSu propuesta: ${d.visor}`
    });
    console.log(`[PRESUPUESTO] aviso enviado · ${d.codigo} · ${platos} platos`);
  }

  return { propuesta, avisarUso, CODIGO_OK };
}

module.exports = { crearRutas, propuesta, nombreLimpio, formatoDe };
