// Reads the Department of Energy's weekly NCR liquid-fuel price monitoring.
//
// DOE lists one PDF per week on its "NCR Pump Prices" page, grouped by year and
// month, each link labelled with the week it covers ("November 24 to 30"). The
// PDF ends with a "Prevailing retail prices" summary whose Diesel row holds the
// overall low, overall high and common price for Metro Manila that week.

export const DOE_NCR_PAGE = 'https://doe.gov.ph/data-and-prices/liquid-fuels/retail-pump-prices/ncr-pump-prices';
const PDF_HOST = 'd24qbtp4vooyzi.cloudfront.net';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december'];
const monthIndex = name => MONTHS.indexOf(String(name).toLowerCase());
const iso = (year, month, day) => `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const decode = text => text.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export class DoeFormatError extends Error {}

// Every weekly report link on the page, with the start date of the week it covers.
export function listReports(html) {
  const reports = [];
  let year = null, groupMonth = null;
  const token = /<strong>\s*(\d{4})\s*<\/strong>|<li[^>]*>\s*([A-Za-z]+)\s*<\/li>|<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  for (const match of html.matchAll(token)) {
    if (match[1]) { year = Number(match[1]); groupMonth = null; continue; }
    if (match[2]) { if (monthIndex(match[2]) >= 0) groupMonth = monthIndex(match[2]); continue; }
    let url;
    try { url = new URL(match[3].replace(/&amp;/g, '&'), DOE_NCR_PAGE); } catch { continue; }
    if (url.protocol !== 'https:' || url.hostname !== PDF_HOST || !/\.pdf$/i.test(decodeURIComponent(url.pathname))) continue;
    const label = decode(match[4]);
    const start = label.match(/^([A-Za-z]+)\s+(\d{1,2})\b/);
    if (!year || !start || monthIndex(start[1]) < 0) continue;
    const month = monthIndex(start[1]);
    // A week listed under January that starts in December began the year before.
    const startYear = groupMonth !== null && month > groupMonth + 6 ? year - 1 : year;
    reports.push({ url: url.href, label, weekStart: iso(startYear, month, Number(start[2])) });
  }
  return reports;
}

export function latestReport(html) {
  const reports = listReports(html);
  if (!reports.length) throw new DoeFormatError('No weekly NCR price reports found on the DOE page.');
  return reports.reduce((best, report) => (report.weekStart > best.weekStart ? report : best));
}

// Groups PDF text items into visual lines (top to bottom, left to right).
export function textLines(items) {
  const rows = [];
  for (const item of items) {
    const text = String(item.str ?? '').trim();
    if (!text) continue;
    const [x, y] = [item.transform[4], item.transform[5]];
    let row = rows.find(candidate => Math.abs(candidate.y - y) <= 2);
    if (!row) { row = { y, cells: [] }; rows.push(row); }
    row.cells.push({ x, text });
  }
  return rows.sort((a, b) => b.y - a.y).map(row => row.cells.sort((a, b) => a.x - b.x).map(cell => cell.text).join(' '));
}

export async function pdfLines(bytes, getDocumentProxy) {
  const pdf = await getDocumentProxy(bytes);
  const lines = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    lines.push(...textLines((await page.getTextContent()).items));
  }
  return lines;
}

const price = text => {
  const value = Number(text);
  return Number.isFinite(value) && value > 20 && value < 300 ? value : null;
};

// Week covered and diesel prices from the report's text lines.
export function parseDiesel(lines) {
  const text = lines.join('\n');
  const week = text.match(/for the week of\s+([A-Za-z]+)\s+(\d{1,2})\s*[-–]\s*(?:([A-Za-z]+)\s+)?(\d{1,2}),?\s*(\d{4})/i);
  if (!week) throw new DoeFormatError('The report does not state the week it covers.');
  const startMonth = monthIndex(week[1]), endMonth = week[3] ? monthIndex(week[3]) : startMonth, endYear = Number(week[5]);
  if (startMonth < 0 || endMonth < 0) throw new DoeFormatError('The report week could not be read.');
  const weekStart = iso(startMonth > endMonth ? endYear - 1 : endYear, startMonth, Number(week[2]));
  const weekEnd = iso(endYear, endMonth, Number(week[4]));

  // Preferred: the summary table row "Diesel <low> <high> <common>".
  let low = null, high = null, common = null;
  for (const line of lines) {
    const row = line.match(/^Diesel\s+(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)\s*$/);
    if (row) { [low, high, common] = row.slice(1).map(price); break; }
  }
  // Fallback: combine each city's "DIESEL … <low> - <high> <common>" row.
  if (low === null || high === null || common === null) {
    const lows = [], highs = [], commons = [];
    for (const line of lines) {
      if (!/^DIESEL\b(?!\s+PLUS)/.test(line)) continue;
      const range = [...line.matchAll(/(\d+\.\d+)\s*-\s*(\d+\.\d+)(?:\s+(\d+\.\d+))?/g)].at(-1);
      if (!range) continue;
      if (price(range[1]) !== null) lows.push(price(range[1]));
      if (price(range[2]) !== null) highs.push(price(range[2]));
      if (range[3] && price(range[3]) !== null) commons.push(price(range[3]));
    }
    if (!lows.length || !highs.length) throw new DoeFormatError('No diesel prices found in the report.');
    low = Math.min(...lows); high = Math.max(...highs);
    const sorted = commons.sort((a, b) => a - b);
    common = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  }
  if (low === null || high === null || low > high || (common !== null && (common < low || common > high))) {
    throw new DoeFormatError('The diesel prices in the report are not a valid range.');
  }
  return { weekStart, weekEnd, low, high, common };
}
