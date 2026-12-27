// Shared by the catalog, the admin editor and the API. Callers apply access
// and category filters first. Only searchable metadata enters this index.
const cache = new WeakMap();
function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}+#.]+|(?<!\d)\.|\.(?!\d)/gu, ' ')
    .trim().replace(/ +/g,' ');
}
function aliases(text) {
  return text.replace(/剪映(?:专业版)?/g,'jianying')
    .replace(/火狐(?:浏览器)?/g,'firefox')
    .replace(/谷歌浏览器|google ?chrome/g,'chrome')
    .replace(/(?:微软)?edge浏览器/g,'edge')
    .replace(/[pр]ot[pр]layer/g,'potplayer')
    .replace(/(?<![a-z])win(?:dows)? ?(?=(?:7|8|10|11)(?!\d))/g,'windows')
    .replace(/(?<![a-z])(?:adobe ?)?(?:pr(?![a-z])|premiere(?: pro)?)/g,'premiere')
    .replace(/(?<![a-z])(?:adobe ?)?(?:ps(?![a-z])|photoshop)/g,'photoshop');
}
function index(record) {
  const values = [record.title,record.filename,record.version,record.category,record.description];
  const saved = cache.get(record);
  if (saved && values.every((v,i)=>v===saved.values[i])) return saved;
  const fields = values.map(normalize);
  const names = fields.slice(0,2).map(aliases);
  // Do not join separate numbers (e.g. Win11_24H2 or PS2024(64bit)).
  const compact = [...fields.slice(0,2), ...names].map(s=>s.replace(/(?<!\d) | (?!\d)/g,''));
  const category = aliases(fields[3]).replace(/[ 与]/g,'');
  const description = aliases(fields[4]);
  const keywords = [];
  if (names.some(s=>/chrome|firefox|microsoftedge/.test(s))) keywords.push('浏览器');
  if (names.some(s=>s.includes('chrome'))) keywords.push('谷歌');
  // Mixed-case installers such as SteamSetup should tolerate "steem" too.
  const camel = values.slice(0,2).join(' ').normalize('NFKC')
    .replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase();
  const words = [...new Set([...names,camel].join(' ').match(/[a-z]{4,}/g))];
  const entry = {values, fields, compact, words, category, description, keywords};
  cache.set(record,entry);
  return entry;
}

// At most one typo, including a transposition. No distance matrix or user regex.
function near(a,b) {
  if (Math.abs(a.length-b.length)>1) return false;
  if (a.length<b.length) [a,b]=[b,a];
  let i=0;
  while (i<a.length && a[i]===b[i]) i++;
  if (a.length!==b.length) return a.slice(i+1)===b.slice(i);
  return a.slice(i+1)===b.slice(i+1) ||
    (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2));
}
function contains(text,term) {
  // Version prefixes are useful, but 2.4 should not match 12.4, 1.2.4 or 2.40.
  for (let i=text.indexOf(term); i>=0; i=text.indexOf(term,i+1)) {
    if (/^\d/.test(term) && /[.\d]/.test(text[i-1])) continue;
    if (/\d$/.test(term) && /\d/.test(text[i+term.length])) continue;
    if (/^[a-z]{1,2}$/.test(term) && i && /[a-z]/.test(text[i-1])) continue;
    return true;
  }
  return false;
}
function score(entry,term) {
  const {fields,compact,words} = entry;
  if (fields[0]===term || fields[1]===term) return 10;
  if (contains(fields[0],term) || contains(fields[1],term)) return 8;
  if (compact.some(s=>contains(s,term))) return 7;
  if (contains(fields[2],term) || contains(fields[3],term) || contains(entry.category,term)) return 5;
  if (entry.keywords.includes(term)) return 4;
  if (contains(fields[4],term) || (entry.description!==fields[4] && contains(entry.description,term))) return 3;
  if (/^[a-z]{5,32}$/.test(term) && words.some(w=>near(term,w))) return 1;
  return 0;
}

export function searchResources(records, query) {
  if (!query?.trim()) return records.slice();
  const phrase = normalize(query);
  const terms = [...new Set(aliases(phrase).split(' ').filter(s=>/[\p{L}\p{N}]/u.test(s))
    .map(s=>s.replace(/^v(?=\d+(?:\.\d+)*$)/,'')))];
  if (!terms.length) return [];
  const matches = [];
  for (const record of records) {
    const entry = index(record);
    let rank = 0;
    for (const term of terms) {
      const weight = score(entry,term);
      if (!weight) { rank=0; break; }
      rank+=weight;
    }
    if (!rank) continue;
    if (entry.fields[0]===phrase) rank+=10;
    else if (entry.fields[0].startsWith(phrase)) rank+=3;
    matches.push({record,rank});
  }
  return matches.sort((a,b)=>b.rank-a.rank).map(m=>m.record);
}
