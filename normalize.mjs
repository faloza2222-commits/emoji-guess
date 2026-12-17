// مقارنة الإجابات العربية: تجاهل الهمزات والتشكيل و«ال» التعريف واختلاف ي/ى وة/ه والمسافات والعلامات

const TASHKEEL = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g; // تشكيل + تطويل
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function normalize(text) {
  let s = String(text || '').toLowerCase().normalize('NFKC');
  s = s.replace(TASHKEEL, '');
  s = s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
  s = s
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ء/g, '')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
  // نشيل «ال» من أول كل كلمة (لو الكلمة أطول من حرفين بعدها)
  s = s
    .split(/\s+/)
    .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w))
    .join(' ');
  // نشيل أي حاجة مش حرف أو رقم (المسافات والعلامات)
  s = s.replace(/[^\p{L}\p{N}]/gu, '');
  return s;
}

// مسافة التعديل بين كلمتين (لسماحية غلطة إملائية واحدة في الإجابات الطويلة)
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// هل الإجابة المكتوبة تطابق الإجابة الصحيحة أو أي صيغة بديلة؟
export function isCorrect(given, answer, alts = []) {
  const g = normalize(given);
  if (!g) return false;
  for (const option of [answer, ...alts]) {
    const o = normalize(option);
    if (!o) continue;
    if (g === o) return true;
    // غلطة حرف واحد مسموحة لو الإجابة 7 حروف أو أكتر
    if (o.length >= 7 && editDistance(g, o, 1) <= 1) return true;
  }
  return false;
}
