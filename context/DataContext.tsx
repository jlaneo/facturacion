
import React, { createContext, useContext, useState, ReactNode, useEffect, useCallback } from 'react';
import { supabase, isConfigured } from '../lib/supabaseClient';
import { Client, Product, Invoice, InvoiceItem, CompanySettings, Supplier, PurchaseInvoice, ExpenseCategory, Expense, RecurringInvoice, RecurringInvoiceStatus, Frequency, Category } from '../types';
import { DEFAULT_COMPANY_SETTINGS } from '../constants';
import { toISODate, parseISODate, endOfMonth, addDays, todayISO } from '../lib/dates';
import { computeTotals, taxRateFor, isIssued } from '../lib/invoiceMath';

interface DataContextType {
    clients: Client[];
    addClient: (client: Omit<Client, 'id' | 'user_id'>) => Promise<void>;
    updateClient: (client: Client) => Promise<void>;
    deleteClient: (id: string) => Promise<void>;
    suppliers: Supplier[];
    addSupplier: (supplier: Omit<Supplier, 'id' | 'user_id'>) => Promise<void>;
    updateSupplier: (supplier: Supplier) => Promise<void>;
    deleteSupplier: (id: string) => Promise<void>;
    products: Product[];
    addProduct: (product: Omit<Product, 'id' | 'user_id'>) => Promise<void>;
    updateProduct: (product: Product) => Promise<void>;
    deleteProduct: (id: string) => Promise<void>;
    invoices: Invoice[];
    addInvoice: (invoice: Omit<Invoice, 'id' | 'user_id'>) => Promise<Invoice>;
    updateInvoice: (invoice: Invoice) => Promise<Invoice>;
    deleteInvoice: (id: string) => Promise<void>;
    deleteDraftInvoices: () => Promise<void>;
    createRectificationDraft: (original: Invoice) => Promise<Invoice>;
    generateNextMonthlyInvoice: (clientId: string, targetMonthDate?: Date) => Promise<{ success: boolean; message: string }>;
    purchaseInvoices: PurchaseInvoice[];
    addPurchaseInvoice: (invoice: Omit<PurchaseInvoice, 'id' | 'user_id'>) => Promise<PurchaseInvoice>;
    updatePurchaseInvoice: (invoice: PurchaseInvoice) => Promise<void>;
    deletePurchaseInvoice: (id: string) => Promise<void>;
    expenseCategories: ExpenseCategory[];
    addExpenseCategory: (category: Omit<ExpenseCategory, 'id' | 'user_id' | 'created_at'>) => Promise<void>;
    updateExpenseCategory: (category: ExpenseCategory) => Promise<void>;
    deleteExpenseCategory: (id: string) => Promise<void>;
    expenses: Expense[];
    addExpense: (expense: Omit<Expense, 'id' | 'user_id' | 'created_at'>) => Promise<void>;
    updateExpense: (expense: Expense) => Promise<void>;
    deleteExpense: (id: string) => Promise<void>;
    recurringInvoices: RecurringInvoice[];
    addRecurringInvoice: (ri: Omit<RecurringInvoice, 'id' | 'user_id'>) => Promise<void>;
    updateRecurringInvoice: (ri: RecurringInvoice) => Promise<void>;
    deleteRecurringInvoice: (id: string) => Promise<void>;
    generatePendingRecurringInvoices: () => Promise<{ success: number; failed: number }>;
    settings: CompanySettings;
    updateSettings: (settings: CompanySettings) => Promise<void>;
    isLoading: boolean;
}

const DataContext = createContext<DataContextType | undefined>(undefined);

export const DataProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [isLoading, setIsLoading] = useState(true);
    const [clients, setClients] = useState<Client[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [products, setProducts] = useState<Product[]>([]);
    const [invoices, setInvoices] = useState<Invoice[]>([]);
    const [purchaseInvoices, setPurchaseInvoices] = useState<PurchaseInvoice[]>([]);
    const [expenseCategories, setExpenseCategories] = useState<ExpenseCategory[]>([]);
    const [expenses, setExpenses] = useState<Expense[]>([]);
    const [recurringInvoices, setRecurringInvoices] = useState<RecurringInvoice[]>([]);
    const [settings, setSettings] = useState<CompanySettings>(DEFAULT_COMPANY_SETTINGS);

    const fetchData = useCallback(async () => {
        if (!isConfigured || !supabase) {
            setIsLoading(false);
            return;
        }
        
        setIsLoading(true);
        try {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session) {
                setIsLoading(false);
                return;
            }

            const [
                { data: clientsData },
                { data: suppliersData },
                { data: productsData },
                { data: invoicesData },
                { data: purchaseInvoicesData },
                { data: settingsData },
                { data: expenseCategoriesData },
                { data: expensesData },
                { data: recurringInvoicesData }
            ] = await Promise.all([
                supabase.from('clients').select('*'),
                supabase.from('suppliers').select('*'),
                supabase.from('products').select('*'),
                supabase.from('invoices').select('*'),
                supabase.from('purchase_invoices').select('*'),
                supabase.from('settings').select('*').limit(1).single(),
                supabase.from('expense_categories').select('*'),
                supabase.from('expenses').select('*'),
                supabase.from('recurring_invoices').select('*')
            ]);

            setClients(clientsData || []);
            setSuppliers(suppliersData || []);
            setProducts(productsData || []);
            setInvoices(invoicesData || []);
            setPurchaseInvoices(purchaseInvoicesData || []);
            setExpenseCategories(expenseCategoriesData || []);
            setExpenses(expensesData || []);
            setRecurringInvoices(recurringInvoicesData || []);
            if (settingsData) setSettings(settingsData);
        } catch (error: any) {
            console.error("Error fetching data:", error.message || error);
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!isConfigured) {
            setIsLoading(false);
            return;
        }
        fetchData();
        const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
          if (event === 'SIGNED_IN') fetchData();
        });
        return () => subscription.unsubscribe();
    }, [fetchData]);

    // El número de factura, los snapshots y issued_at los asigna la BD (trigger invoices_guard)
    // en el momento de emitir. Aquí nunca se envían.
    const invoiceEditablePayload = (inv: Omit<Invoice, 'id' | 'user_id'>) => ({
        client_id: inv.client_id,
        issue_date: inv.issue_date,
        due_date: inv.due_date,
        items: inv.items,
        subtotal: inv.subtotal,
        tax: inv.tax,
        total: inv.total,
        status: inv.status,
        series: inv.series || 'F',
        tax_rate: inv.tax_rate ?? 0,
        irpf_rate: inv.irpf_rate ?? 0,
        irpf_amount: inv.irpf_amount ?? 0,
        rectifies_invoice_id: inv.rectifies_invoice_id ?? null,
        rectification_reason: inv.rectification_reason ?? null,
    });

    const addInvoice = async (invoiceData: Omit<Invoice, 'id' | 'user_id'>): Promise<Invoice> => {
        if (!supabase) throw new Error("Supabase no configurado");
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) throw new Error("No autenticado");

        const payload = { user_id: user.id, ...invoiceEditablePayload(invoiceData) };
        const { data, error } = await supabase.from('invoices').insert([payload]).select();
        if (error) throw new Error(error.message);
        setInvoices(prev => [...prev, data![0]]);
        return data![0];
    };

    /** Guarda una factura. Si ya está emitida solo se envían estado y vencimiento (la BD bloquea el resto). */
    const updateInvoice = async (inv: Invoice): Promise<Invoice> => {
        if (!supabase) throw new Error("Supabase no configurado");
        const current = invoices.find(i => i.id === inv.id);
        const alreadyIssued = current ? isIssued(current) : isIssued(inv);
        const dbPayload = alreadyIssued
            ? { status: inv.status, due_date: inv.due_date }
            : invoiceEditablePayload(inv);
        const { data, error } = await supabase.from('invoices').update(dbPayload).eq('id', inv.id).select();
        if (error) throw new Error(error.message);
        setInvoices(prev => prev.map(i => i.id === inv.id ? data![0] : i));
        return data![0];
    };

    const deleteInvoice = async (id: string) => {
        if (!supabase) return;
        const inv = invoices.find(i => i.id === id);
        if (inv && isIssued(inv)) throw new Error('Las facturas emitidas no se pueden borrar. Emite una rectificativa.');
        const { error } = await supabase.from('invoices').delete().eq('id', id);
        if (error) throw new Error(error.message);
        setInvoices(prev => prev.filter(i => i.id !== id));
    };

    const deleteDraftInvoices = async () => {
        if (!supabase) return;
        const { error } = await supabase.from('invoices').delete().eq('status', 'Borrador');
        if (error) throw new Error(error.message);
        setInvoices(prev => prev.filter(i => i.status !== 'Borrador'));
    };

    /** Crea un borrador de rectificativa (serie R) que anula la original con importes en negativo. */
    const createRectificationDraft = async (original: Invoice): Promise<Invoice> => {
        if (!isIssued(original)) throw new Error('Solo se pueden rectificar facturas emitidas.');
        const items = (original.items || []).map(it => ({ ...it, id: crypto.randomUUID(), quantity: -Math.abs(Number(it.quantity) || 0) }));
        const taxRate = original.tax_rate ?? 0;
        const irpfRate = original.irpf_rate ?? 0;
        const totals = computeTotals(items, taxRate, irpfRate);
        const today = todayISO();
        return addInvoice({
            invoice_number: null,
            client_id: original.client_id,
            issue_date: today,
            due_date: today,
            items,
            ...totals,
            status: 'Borrador',
            series: 'R',
            tax_rate: taxRate,
            irpf_rate: irpfRate,
            rectifies_invoice_id: original.id,
            rectification_reason: '',
        });
    };

    const addPurchaseInvoice = async (d: any) => { 
        if (supabase) { 
            const { data: { user } } = await supabase.auth.getUser(); 
            const dbPayload = {
                user_id: user?.id,
                supplier_id: d.supplier_id,
                invoice_number: d.invoice_number,
                issue_date: d.issue_date,
                due_date: d.due_date,
                subtotal: d.subtotal,
                tax: d.tax,
                total: d.total,
                status: d.status
            };
            const { data, error } = await supabase.from('purchase_invoices').insert([dbPayload]).select(); 
            if (error) throw new Error(error.message); 
            if (data && data[0]) { 
                setPurchaseInvoices(p => [...p, data[0]]); 
                return data[0]; 
            } 
        } 
        throw new Error("Error en insert"); 
    };

    const updatePurchaseInvoice = async (d: any) => { 
        if (supabase) { 
            const { id } = d;
            const dbPayload = {
                supplier_id: d.supplier_id,
                invoice_number: d.invoice_number,
                issue_date: d.issue_date,
                due_date: d.due_date,
                subtotal: d.subtotal,
                tax: d.tax,
                total: d.total,
                status: d.status
            };
            const { data, error } = await supabase.from('purchase_invoices').update(dbPayload).eq('id', id).select(); 
            if (error) throw new Error(error.message); 
            if (data) setPurchaseInvoices(p => p.map(i => i.id === id ? data[0] : i)); 
        } 
    };

    const deletePurchaseInvoice = async (id: string) => { if (supabase) { const { error } = await supabase.from('purchase_invoices').delete().eq('id', id); if (error) throw new Error(error.message); setPurchaseInvoices(p => p.filter(i => i.id !== id)); } };

    const generateNextMonthlyInvoice = async (clientId: string, targetMonthDate?: Date) => {
        const client = clients.find(c => c.id === clientId);
        if (!client) return { success: false, message: "Cliente no encontrado." };

        // Solo facturas ordinarias como plantilla (nunca una rectificativa)
        const clientInvoices = invoices
            .filter(inv => inv.client_id === clientId && (inv.series || 'F') === 'F')
            .sort((a, b) => parseISODate(b.issue_date).getTime() - parseISODate(a.issue_date).getTime());

        let items: InvoiceItem[] = [];
        let issueDate: string;
        let dueDate: string;

        if (clientInvoices.length > 0) {
            const lastInvoice = clientInvoices[0];
            const baseDate = parseISODate(lastInvoice.issue_date);
            const ref = targetMonthDate ? new Date(targetMonthDate) : new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 1);
            // Último día del mes objetivo; vencimiento el 15 del mes siguiente
            const targetDate = endOfMonth(ref.getFullYear(), ref.getMonth());
            issueDate = toISODate(targetDate);
            dueDate = toISODate(new Date(targetDate.getFullYear(), targetDate.getMonth() + 1, 15));
            items = lastInvoice.items.map(it => ({ ...it, id: crypto.randomUUID() }));
        } else if (client.monthly_maintenance_fee && client.monthly_maintenance_fee > 0) {
            const ref = targetMonthDate ? new Date(targetMonthDate) : new Date();
            const targetDate = endOfMonth(ref.getFullYear(), ref.getMonth());
            issueDate = toISODate(targetDate);
            dueDate = toISODate(new Date(targetDate.getFullYear(), targetDate.getMonth() + 1, 15));

            items = [{
                id: crypto.randomUUID(),
                product_id: null,
                description: `Mantenimiento Mensual - ${client.name}`,
                category: Category.Maintenance,
                quantity: 1,
                unit_price: client.monthly_maintenance_fee
            }];
        } else {
            return { success: false, message: "Sin facturas previas ni cuota de mantenimiento configurada." };
        }

        const taxRate = taxRateFor(client, settings);
        const irpfRate = Number(settings.irpf_rate) || 0;

        try {
            await addInvoice({
                client_id: clientId,
                invoice_number: null,
                issue_date: issueDate,
                due_date: dueDate,
                items,
                ...computeTotals(items, taxRate, irpfRate),
                tax_rate: taxRate,
                irpf_rate: irpfRate,
                series: 'F',
                status: 'Borrador'
            });
            return { success: true, message: `Borrador generado con éxito para ${client.name}.` };
        } catch (error: any) {
            return { success: false, message: "Error al generar: " + error.message };
        }
    };

    const addClient = async (d: any) => { if (supabase) { const { data: { user } } = await supabase.auth.getUser(); const { data, error } = await supabase.from('clients').insert([{ ...d, user_id: user?.id }]).select(); if (error) throw new Error(error.message); if (data) setClients(p => [...p, ...data]); } };
    const updateClient = async (d: any) => { if (supabase) { const { id, user_id, ...rest } = d; const { data, error } = await supabase.from('clients').update(rest).eq('id', id).select(); if (error) throw new Error(error.message); if (data) setClients(p => p.map(c => c.id === id ? data[0] : c)); } };
    const deleteClient = async (id: string) => { if (supabase) { const { error } = await supabase.from('clients').delete().eq('id', id); if (error) throw new Error(error.message); setClients(p => p.filter(c => c.id !== id)); } };
    const addSupplier = async (d: any) => { if (supabase) { const { data: { user } } = await supabase.auth.getUser(); const { data, error } = await supabase.from('suppliers').insert([{ ...d, user_id: user?.id }]).select(); if (error) throw new Error(error.message); if (data) setSuppliers(p => [...p, ...data]); } };
    const updateSupplier = async (d: any) => { if (supabase) { const { id, user_id, ...rest } = d; const { data, error } = await supabase.from('suppliers').update(rest).eq('id', id).select(); if (error) throw new Error(error.message); if (data) setSuppliers(p => p.map(s => s.id === id ? data[0] : s)); } };
    const deleteSupplier = async (id: string) => { if (supabase) { const { error } = await supabase.from('suppliers').delete().eq('id', id); if (error) throw new Error(error.message); setSuppliers(p => p.filter(s => s.id !== id)); } };
    const addProduct = async (d: any) => { if (supabase) { const { data: { user } } = await supabase.auth.getUser(); const { data, error } = await supabase.from('products').insert([{ ...d, user_id: user?.id }]).select(); if (error) throw new Error(error.message); if (data) setProducts(p => [...p, ...data]); } };
    const updateProduct = async (d: any) => { if (supabase) { const { id, user_id, ...rest } = d; const { data, error } = await supabase.from('products').update(rest).eq('id', id).select(); if (error) throw new Error(error.message); if (data) setProducts(p => p.map(it => it.id === id ? data[0] : it)); } };
    const deleteProduct = async (id: string) => { if (supabase) { const { error } = await supabase.from('products').delete().eq('id', id); if (error) throw new Error(error.message); setProducts(p => p.filter(it => it.id !== id)); } };
    const addExpenseCategory = async (d: any) => { if (supabase) { const { data: { user } } = await supabase.auth.getUser(); const { data, error } = await supabase.from('expense_categories').insert([{ ...d, user_id: user?.id }]).select(); if (error) throw new Error(error.message); if (data) setExpenseCategories(p => [...p, ...data]); } };
    const updateExpenseCategory = async (d: any) => { if (supabase) { const { id, user_id, ...rest } = d; const { data, error } = await supabase.from('expense_categories').update(rest).eq('id', id).select(); if (error) throw new Error(error.message); if (data) setExpenseCategories(p => p.map(c => c.id === id ? data[0] : c)); } };
    const deleteExpenseCategory = async (id: string) => { if (supabase) { const { error } = await supabase.from('expense_categories').delete().eq('id', id); if (error) throw new Error(error.message); setExpenseCategories(p => p.filter(c => c.id !== id)); } };
    const addExpense = async (d: any) => { if (supabase) { const { data: { user } } = await supabase.auth.getUser(); const { data, error } = await supabase.from('expenses').insert([{ ...d, user_id: user?.id }]).select(); if (error) throw new Error(error.message); if (data) setExpenses(p => [...p, ...data]); } };
    const updateExpense = async (d: any) => { if (supabase) { const { id, user_id, ...rest } = d; const { data, error } = await supabase.from('expenses').update(rest).eq('id', id).select(); if (error) throw new Error(error.message); if (data) setExpenses(p => p.map(e => e.id === id ? data[0] : e)); } };
    const deleteExpense = async (id: string) => { if (supabase) { const { error } = await supabase.from('expenses').delete().eq('id', id); if (error) throw new Error(error.message); setExpenses(p => p.filter(e => e.id !== id)); } };
    const addRecurringInvoice = async (d: any) => { if (supabase) { const { data: { user } } = await supabase.auth.getUser(); const { data, error } = await supabase.from('recurring_invoices').insert([{ ...d, user_id: user?.id }]).select(); if (error) throw new Error(error.message); if (data) setRecurringInvoices(p => [...p, ...data]); } };
    const updateRecurringInvoice = async (d: any) => { if (supabase) { const { id, user_id, ...rest } = d; const { data, error } = await supabase.from('recurring_invoices').update(rest).eq('id', id).select(); if (error) throw new Error(error.message); if (data) setRecurringInvoices(p => p.map(r => r.id === id ? data[0] : r)); } };
    const deleteRecurringInvoice = async (id: string) => { if (supabase) { const { error } = await supabase.from('recurring_invoices').delete().eq('id', id); if (error) throw new Error(error.message); setRecurringInvoices(p => p.filter(r => r.id !== id)); } };

    const buildDraftFromRecurring = (ri: RecurringInvoice): Omit<Invoice, 'id' | 'user_id'> => {
        const today = new Date();
        const client = clients.find(c => c.id === ri.client_id);
        const items = (ri.items || []).map((it: InvoiceItem) => ({ ...it, id: crypto.randomUUID() }));
        const taxRate = taxRateFor(client, settings);
        const irpfRate = Number(settings.irpf_rate) || 0;
        return {
            client_id: ri.client_id,
            issue_date: toISODate(today),
            due_date: toISODate(addDays(today, 30)),
            items,
            status: 'Borrador',
            invoice_number: null,
            series: 'F',
            tax_rate: taxRate,
            irpf_rate: irpfRate,
            ...computeTotals(items, taxRate, irpfRate),
        };
    };

    const generatePendingRecurringInvoices = async () => {
        const today = new Date();
        today.setHours(0,0,0,0);
        const pending = recurringInvoices.filter(ri => ri.status === 'active' && parseISODate(ri.next_due_date) <= today);
        let s = 0, f = 0;
        for (const ri of pending) {
            try {
                await addInvoice(buildDraftFromRecurring(ri));
                const nextDate = parseISODate(ri.next_due_date);
                nextDate.setMonth(nextDate.getMonth() + 1);
                await updateRecurringInvoice({ ...ri, next_due_date: toISODate(nextDate) });
                s++;
            } catch { f++; }
        }
        return { success: s, failed: f };
    };

    const updateSettings = async (s: any) => {
        if (!supabase) return;
        const { data: { user } } = await supabase.auth.getUser();
        const { id, user_id, created_at, ...payload } = s;
        const { data, error } = await supabase.from('settings').update(payload).eq('user_id', user?.id).select().single();
        if (error) throw new Error(error.message);
        setSettings(data || s);
    };

    return (
        <DataContext.Provider value={{
            clients, addClient, updateClient, deleteClient,
            suppliers, addSupplier, updateSupplier, deleteSupplier,
            products, addProduct, updateProduct, deleteProduct,
            invoices, addInvoice, updateInvoice, deleteInvoice, deleteDraftInvoices, createRectificationDraft, generateNextMonthlyInvoice,
            purchaseInvoices, addPurchaseInvoice, updatePurchaseInvoice, deletePurchaseInvoice,
            expenseCategories, addExpenseCategory, updateExpenseCategory, deleteExpenseCategory,
            expenses, addExpense, updateExpense, deleteExpense,
            recurringInvoices, addRecurringInvoice, updateRecurringInvoice, deleteRecurringInvoice, generatePendingRecurringInvoices,
            settings, updateSettings, isLoading
        }}>
            {children}
        </DataContext.Provider>
    );
};

export const useData = (): DataContextType => {
    const context = useContext(DataContext);
    if (!context) throw new Error('useData must be used within a DataProvider');
    return context;
};
