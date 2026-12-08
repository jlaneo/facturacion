import React, { useState } from 'react';
import { useData } from '../context/DataContext';
import { Invoice, InvoiceItem, Category, InvoiceStatus } from '../types';
import { TrashIcon, PlusIcon } from '../components/icons';
import { generateInvoicePDF } from '../lib/pdfGenerator';
import { formatCurrency } from '../lib/utils';
import { toISODate, endOfMonth, formatDateES } from '../lib/dates';
import { computeTotals, taxRateFor, isIssued } from '../lib/invoiceMath';

interface InvoiceFormProps {
    existingInvoice: Invoice | null;
    onDone: () => void;
}

const newItem = (): InvoiceItem => ({ id: crypto.randomUUID(), product_id: null, description: '', category: Category.Maintenance, quantity: 1, unit_price: 0 });

const InvoiceForm: React.FC<InvoiceFormProps> = ({ existingInvoice, onDone }) => {
    const { clients, products, invoices, addInvoice, updateInvoice, settings } = useData();
    const [saving, setSaving] = useState(false);

    const isRect = existingInvoice?.series === 'R';
    const rectified = isRect ? invoices.find(i => i.id === existingInvoice?.rectifies_invoice_id) || null : null;

    const [invoiceData, setInvoiceData] = useState(() => {
        if (existingInvoice) {
            return {
                client_id: existingInvoice.client_id,
                issue_date: existingInvoice.issue_date,
                due_date: existingInvoice.due_date,
                items: existingInvoice.items || [],
                irpf_rate: Number(existingInvoice.irpf_rate) || 0,
                rectification_reason: existingInvoice.rectification_reason || '',
            };
        }
        // Días 1-15: fecha = último día del mes anterior. Días 16+: último día del mes actual.
        const today = new Date();
        const issueDate = today.getDate() <= 15
            ? endOfMonth(today.getFullYear(), today.getMonth() - 1)
            : endOfMonth(today.getFullYear(), today.getMonth());
        const dueDate = new Date(issueDate.getFullYear(), issueDate.getMonth() + 1, 15);
        return {
            client_id: '',
            issue_date: toISODate(issueDate),
            due_date: toISODate(dueDate),
            items: [newItem()],
            irpf_rate: Number(settings.irpf_rate) || 0,
            rectification_reason: '',
        };
    });

    // Una factura emitida no se edita: se rectifica.
    if (existingInvoice && isIssued(existingInvoice)) {
        return (
            <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
                <h1 className="text-2xl font-bold">Factura {existingInvoice.invoice_number}</h1>
                <p>Esta factura ya está emitida y no se puede modificar. Si hay un error, emite una <strong>factura rectificativa</strong> desde el listado.</p>
                <button onClick={onDone} className="bg-gray-500 hover:bg-gray-600 text-white font-bold py-2 px-4 rounded-lg">Volver</button>
            </div>
        );
    }

    const selectedClient = clients.find(c => c.id === invoiceData.client_id);
    // En una rectificativa se mantiene el IVA de la factura original
    const taxRate = isRect ? Number(existingInvoice?.tax_rate ?? 0) : taxRateFor(selectedClient, settings);
    const { subtotal, tax, irpf_amount, total } = computeTotals(invoiceData.items, taxRate, invoiceData.irpf_rate);

    const handleItemChange = (index: number, field: keyof InvoiceItem, value: any) => {
        const newItems = [...invoiceData.items];
        const item = { ...newItems[index], [field]: value };
        if (field === 'product_id') {
            const product = products.find(p => p.id === value);
            if (product) {
                item.description = product.name;
                item.unit_price = product.unit_price;
                item.category = product.category;
            } else {
                item.product_id = null;
            }
        }
        newItems[index] = item;
        setInvoiceData(prev => ({ ...prev, items: newItems }));
    };

    const addItem = () => setInvoiceData(prev => ({ ...prev, items: [...prev.items, newItem()] }));
    const removeItem = (index: number) => setInvoiceData(prev => ({ ...prev, items: prev.items.filter((_, i) => i !== index) }));

    const handleSubmit = async (status: InvoiceStatus, download: boolean) => {
        if (!invoiceData.client_id) { alert('Por favor, selecciona un cliente.'); return; }
        if (invoiceData.items.length === 0) { alert('La factura debe tener al menos una línea.'); return; }
        if (isRect && status !== 'Borrador' && !invoiceData.rectification_reason.trim()) {
            alert('Indica el motivo de la rectificación.'); return;
        }
        if (status !== 'Borrador' && !confirm('Al emitir, la factura recibe su número definitivo y ya no podrá modificarse ni borrarse. ¿Emitir?')) return;

        const payload = {
            invoice_number: null,
            client_id: invoiceData.client_id,
            issue_date: invoiceData.issue_date,
            due_date: invoiceData.due_date,
            items: invoiceData.items,
            subtotal, tax, irpf_amount, total,
            tax_rate: taxRate,
            irpf_rate: invoiceData.irpf_rate,
            series: existingInvoice?.series || 'F',
            rectifies_invoice_id: existingInvoice?.rectifies_invoice_id ?? null,
            rectification_reason: isRect ? invoiceData.rectification_reason.trim() : null,
            status,
        } as Omit<Invoice, 'id' | 'user_id'>;

        setSaving(true);
        try {
            const saved = existingInvoice
                ? await updateInvoice({ ...existingInvoice, ...payload })
                : await addInvoice(payload);
            if (download) {
                const client = clients.find(c => c.id === saved.client_id);
                if (client) generateInvoicePDF(saved, client, settings, rectified);
            }
            onDone();
        } catch (error: any) {
            console.error("Failed to save invoice:", error);
            alert(`Error al guardar la factura: ${error?.message || 'error desconocido'}`);
        } finally {
            setSaving(false);
        }
    };

    const addMaintenanceFee = () => {
        if (!selectedClient || !selectedClient.monthly_maintenance_fee) return;
        if (invoiceData.items.some(item => (item.description || '').toLowerCase().includes('mantenimiento mensual'))) {
            alert('La cuota de mantenimiento mensual ya ha sido añadida a esta factura.');
            return;
        }
        setInvoiceData(prev => ({
            ...prev,
            items: [...prev.items, {
                ...newItem(),
                description: `Mantenimiento Mensual - ${selectedClient.name}`,
                unit_price: selectedClient.monthly_maintenance_fee!,
            }]
        }));
    };

    const inputClass = "mt-1 block w-full p-2 border border-gray-300 rounded-md dark:bg-gray-700 dark:border-gray-600 disabled:bg-gray-100 dark:disabled:bg-gray-700 disabled:cursor-not-allowed";

    return (
        <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-6">
            <div>
                <h1 className="text-3xl font-bold">
                    {isRect ? 'Factura Rectificativa (borrador)' : existingInvoice ? 'Editar Borrador' : 'Nueva Factura'}
                </h1>
                <p className="text-sm text-gray-500 mt-1">El número se asigna automáticamente al emitir.</p>
            </div>

            {isRect && (
                <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 space-y-3">
                    <p className="text-sm">
                        Rectifica la factura <strong>{rectified?.invoice_number || '¿?'}</strong>
                        {rectified && <> del {formatDateES(rectified.issue_date)} ({formatCurrency(rectified.total)})</>}.
                        Las líneas vienen en negativo para anularla; ajústalas si solo corriges una parte.
                    </p>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Motivo de la rectificación *</label>
                        <textarea
                            rows={2}
                            value={invoiceData.rectification_reason}
                            onChange={e => setInvoiceData(prev => ({ ...prev, rectification_reason: e.target.value }))}
                            placeholder="Ej.: Error en el importe facturado / Anulación por duplicidad"
                            className={inputClass}
                        />
                    </div>
                </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
                <div className="md:col-span-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Cliente</label>
                    <select
                        value={invoiceData.client_id}
                        onChange={e => setInvoiceData(prev => ({ ...prev, client_id: e.target.value }))}
                        disabled={isRect}
                        className={inputClass}
                    >
                        <option value="">Selecciona un cliente</option>
                        {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                    {selectedClient && (
                        <div className="mt-2 text-xs text-gray-600 dark:text-gray-400">
                            <p>{selectedClient.address}</p>
                            <p>NIF: {selectedClient.tax_id}</p>
                            {selectedClient.is_eu_vat_exempt && (
                                <p className="mt-1 p-1 bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 rounded-md text-center">
                                    Cliente intracomunitario — 0% IVA (inversión del sujeto pasivo)
                                </p>
                            )}
                        </div>
                    )}
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Fecha de Emisión</label>
                    <input type="date" value={invoiceData.issue_date} onChange={e => setInvoiceData(prev => ({ ...prev, issue_date: e.target.value }))} className={inputClass} />
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Fecha de Vencimiento</label>
                    <input type="date" value={invoiceData.due_date} onChange={e => setInvoiceData(prev => ({ ...prev, due_date: e.target.value }))} className={inputClass} />
                </div>
            </div>

            <div className="overflow-x-auto">
                <table className="w-full">
                    <thead>
                        <tr className="border-b dark:border-gray-700">
                            <th className="text-left py-2 pr-2">Producto/Servicio</th>
                            <th className="text-left py-2 pr-2">Descripción</th>
                            <th className="text-left py-2 pr-2">Cant.</th>
                            <th className="text-left py-2 pr-2">Precio</th>
                            <th className="text-left py-2 pr-2">Total</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                        {invoiceData.items.map((item, index) => (
                            <tr key={item.id}>
                                <td className="py-2 pr-2 w-1/4">
                                    <select value={item.product_id || ''} onChange={e => handleItemChange(index, 'product_id', e.target.value)} className="w-full p-2 border border-gray-300 rounded-md dark:bg-gray-700 dark:border-gray-600">
                                        <option value="">Concepto Manual</option>
                                        {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                                    </select>
                                </td>
                                <td className="py-2 pr-2 w-1/3">
                                    <input type="text" value={item.description} onChange={e => handleItemChange(index, 'description', e.target.value)} className="w-full p-2 border border-gray-300 rounded-md dark:bg-gray-700 dark:border-gray-600" />
                                </td>
                                <td className="py-2 pr-2">
                                    <input type="number" min={isRect ? undefined : 0} step="any" value={item.quantity} onChange={e => handleItemChange(index, 'quantity', parseFloat(e.target.value) || 0)} className="w-20 p-2 border border-gray-300 rounded-md dark:bg-gray-700 dark:border-gray-600" />
                                </td>
                                <td className="py-2 pr-2">
                                    <input type="number" min="0" step="any" value={item.unit_price} onChange={e => handleItemChange(index, 'unit_price', parseFloat(e.target.value) || 0)} className="w-24 p-2 border border-gray-300 rounded-md dark:bg-gray-700 dark:border-gray-600" />
                                </td>
                                <td className="py-2 pr-2 font-semibold">{formatCurrency(item.quantity * item.unit_price)}</td>
                                <td className="py-2">
                                    <button onClick={() => removeItem(index)} className="text-red-500 hover:text-red-700"><TrashIcon /></button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            <div className="flex items-center space-x-4">
                <button onClick={addItem} className="bg-gray-200 hover:bg-gray-300 text-gray-800 font-bold py-2 px-4 rounded-lg flex items-center space-x-2 dark:bg-gray-700 dark:hover:bg-gray-600 dark:text-gray-200">
                    <PlusIcon />
                    <span>Añadir Línea</span>
                </button>
                {!isRect && selectedClient && selectedClient.monthly_maintenance_fee && selectedClient.monthly_maintenance_fee > 0 && (
                    <button onClick={addMaintenanceFee} className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-4 rounded-lg flex items-center space-x-2">
                        <PlusIcon />
                        <span>Añadir Cuota Mantenimiento</span>
                    </button>
                )}
            </div>

            <div className="flex justify-between items-start flex-wrap mt-6 gap-6">
                {/* Actividad empresarial (sección 1 IAE): sin retención. El selector solo aparece si se activa en Ajustes. */}
                {((Number(settings.irpf_rate) || 0) > 0 || invoiceData.irpf_rate > 0) && <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Retención IRPF</label>
                    <select
                        value={invoiceData.irpf_rate}
                        onChange={e => setInvoiceData(prev => ({ ...prev, irpf_rate: parseFloat(e.target.value) }))}
                        disabled={isRect}
                        className="mt-1 block p-2 border border-gray-300 rounded-md dark:bg-gray-700 dark:border-gray-600"
                    >
                        <option value={0}>Sin retención</option>
                        <option value={7}>7% (inicio de actividad)</option>
                        <option value={15}>15%</option>
                    </select>
                </div>}

                <div className="w-full sm:w-auto sm:max-w-sm ml-auto">
                    <table className="w-full text-right">
                        <tbody>
                            <tr>
                                <td className="py-2 pr-4 text-gray-600 dark:text-gray-400">Base imponible</td>
                                <td className="py-2 pl-4 font-semibold w-32">{formatCurrency(subtotal)}</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4 text-gray-600 dark:text-gray-400">IVA ({taxRate}%)</td>
                                <td className="py-2 pl-4 font-semibold w-32">{formatCurrency(tax)}</td>
                            </tr>
                            {invoiceData.irpf_rate > 0 && (
                                <tr>
                                    <td className="py-2 pr-4 text-gray-600 dark:text-gray-400">Retención IRPF ({invoiceData.irpf_rate}%)</td>
                                    <td className="py-2 pl-4 font-semibold w-32">{formatCurrency(-irpf_amount)}</td>
                                </tr>
                            )}
                            <tr className="border-t-2 border-gray-300 dark:border-gray-600">
                                <td className="pt-3 pr-4 text-lg font-bold">Total</td>
                                <td className="pt-3 pl-4 text-xl font-bold w-32">{formatCurrency(total)}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>

            <div className="flex justify-end flex-wrap gap-3">
                <button type="button" onClick={onDone} disabled={saving} className="bg-gray-500 hover:bg-gray-600 text-white font-bold py-2 px-4 rounded-lg">Cancelar</button>
                <button type="button" onClick={() => handleSubmit('Borrador', false)} disabled={saving} className="bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded-lg">Guardar borrador</button>
                <button type="button" onClick={() => handleSubmit('Enviada', true)} disabled={saving} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded-lg">Emitir y descargar</button>
            </div>
        </div>
    );
};

export default InvoiceForm;
