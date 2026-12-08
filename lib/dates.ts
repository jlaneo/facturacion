// Utilidades de fecha en hora LOCAL.
// No usar nunca `toISOString().split('T')[0]` para fechas de calendario: convierte a UTC
// y en España (UTC+1/+2) la medianoche local cae en el día anterior.

const pad = (n: number) => String(n).padStart(2, '0');

/** Date -> 'YYYY-MM-DD' usando la fecha local. */
export const toISODate = (d: Date): string =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** 'YYYY-MM-DD' -> Date a medianoche local. */
export const parseISODate = (s: string): Date => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
};

/** 'YYYY-MM-DD' -> 'DD/MM/AAAA'. */
export const formatDateES = (s?: string | null): string =>
    s ? parseISODate(s).toLocaleDateString('es-ES') : '';

export const todayISO = (): string => toISODate(new Date());

/** Último día del mes (month 0-11). */
export const endOfMonth = (year: number, month: number): Date => new Date(year, month + 1, 0);

export const addDays = (d: Date, days: number): Date => {
    const r = new Date(d);
    r.setDate(r.getDate() + days);
    return r;
};
