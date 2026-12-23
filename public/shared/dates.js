// Arabic dates with the month names used in Syria and ordinary digits, the same on every phone.
const MONTHS = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

// "2026-12-23" -> "23 كانون الأول"
export const dayMonth = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
// -> "الأربعاء 23 كانون الأول"
export const weekdayDate = (iso) => `${DAYS[new Date(`${iso.slice(0, 10)}T12:00:00Z`).getUTCDay()]} ${dayMonth(iso)}`;
// "2026-12" -> "كانون الأول 2026"
export const monthYear = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
