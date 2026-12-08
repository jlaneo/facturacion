import { Client, CompanySettings, Invoice, InvoiceItem } from '../types';

export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

export interface InvoiceTotals {
    subtotal: number;
    tax: number;
    irpf_amount: number;
    total: number;
}

export const computeTotals = (items: InvoiceItem[], taxRate: number, irpfRate: number): InvoiceTotals => {
    const subtotal = round2((items || []).reduce((acc, it) => acc + (Number(it.quantity) || 0) * (Number(it.unit_price) || 0), 0));
    const tax = round2(subtotal * (taxRate || 0) / 100);
    const irpf_amount = round2(subtotal * (irpfRate || 0) / 100);
    return { subtotal, tax, irpf_amount, total: round2(subtotal + tax - irpf_amount) };
};

/** IVA aplicable a un cliente: 0 si es intracomunitario (inversión del sujeto pasivo). */
export const taxRateFor = (client: Pick<Client, 'is_eu_vat_exempt'> | undefined | null, settings: CompanySettings): number =>
    client?.is_eu_vat_exempt ? 0 : Number(settings.iva) || 0;

export const isIssued = (inv: Pick<Invoice, 'status'>): boolean => inv.status !== 'Borrador';

export const EU_REVERSE_CHARGE_NOTE =
    'Operación no sujeta al IVA español (art. 69.Uno.1º Ley 37/1992). Inversión del sujeto pasivo: el IVA lo autoliquida el destinatario.';

/** Ordenación natural de números de factura (los borradores, sin número, al final). */
export const compareInvoiceNumbers = (a?: string | null, b?: string | null): number => {
    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;
    return a.localeCompare(b, 'es', { numeric: true });
};
