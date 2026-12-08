import { Category, CompanySettings } from './types';

export const CATEGORIES: Category[] = [
    Category.Maintenance,
    Category.Licenses,
    Category.Cloud,
];

// Solo valores de arranque mientras cargan los ajustes reales desde Supabase.
// No poner aquí datos personales: este fichero acaba en el bundle público.
export const DEFAULT_COMPANY_SETTINGS: CompanySettings = {
    name: '',
    commercial_name: 'neoSoporte',
    tax_id: '',
    address: '',
    email: '',
    iva: 21,
    template_color: '#3b82f6',
    irpf_rate: 0,
};
