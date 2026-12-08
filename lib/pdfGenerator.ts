
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Invoice, Client, CompanySettings, ClientSnapshot, IssuerSnapshot } from '../types';
import { formatCurrency } from './utils';
import { formatDateES } from './dates';
import { EU_REVERSE_CHARGE_NOTE, isIssued } from './invoiceMath';

type jsPDFWithAutoTable = jsPDF & {
  lastAutoTable: {
    finalY: number;
  };
};

/**
 * Genera el PDF de una factura.
 * - Facturas emitidas: usa los datos de cliente/emisor congelados al emitir (snapshots),
 *   de modo que un cambio posterior en Ajustes o en la ficha del cliente no altera facturas pasadas.
 *   IBAN/teléfono caen a los Ajustes actuales si el snapshot no los tiene (histórico anterior a 2026-12).
 * - Borradores: datos actuales y marca BORRADOR.
 */
export const generateInvoicePDF = (invoice: Invoice, client: Client, settings: CompanySettings, rectified?: Invoice | null) => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true }) as jsPDFWithAutoTable;

    const issued = isIssued(invoice);
    const isRect = invoice.series === 'R';

    const currentIssuer: IssuerSnapshot = {
        name: settings.name, commercial_name: settings.commercial_name, tax_id: settings.tax_id,
        address: settings.address, email: settings.email, phone: settings.phone,
        iban: settings.iban, bank_name: settings.bank_name,
    };
    const snapIssuer = issued ? invoice.issuer_snapshot : null;
    const issuer: IssuerSnapshot = {
        ...currentIssuer,
        ...(snapIssuer || {}),
        phone: snapIssuer?.phone || currentIssuer.phone,
        iban: snapIssuer?.iban || currentIssuer.iban,
        bank_name: snapIssuer?.bank_name || currentIssuer.bank_name,
    };
    const cust: ClientSnapshot = (issued && invoice.client_snapshot) || {
        name: client.name, tax_id: client.tax_id, address: client.address, email: client.email,
        is_eu_vat_exempt: !!client.is_eu_vat_exempt,
    };

    const taxRate = invoice.tax_rate ?? (invoice.subtotal ? Math.round(invoice.tax / invoice.subtotal * 100) : 0);
    const irpfRate = Number(invoice.irpf_rate) || 0;
    const irpfAmount = Number(invoice.irpf_amount) || 0;
    const reverseCharge = cust.is_eu_vat_exempt && Number(taxRate) === 0;

    doc.setFont('helvetica');
    const pageHeight = doc.internal.pageSize.height || doc.internal.pageSize.getHeight();
    const pageWidth = doc.internal.pageSize.width || doc.internal.pageSize.getWidth();
    const templateColor = settings.template_color || '#26292e';
    let y = 20;

    // Marca de agua con el logo
    if (settings.logo) {
        try {
            const logoData = settings.logo;
            const formatMatch = logoData.match(/^data:image\/(png|jpeg|jpg);base64,/);
            const format = formatMatch ? formatMatch[1].toUpperCase() : 'PNG';
            const imgProps = doc.getImageProperties(logoData);
            const watermarkWidth = pageWidth * 0.6;
            const watermarkHeight = (imgProps.height * watermarkWidth) / imgProps.width;
            const watermarkX = (pageWidth - watermarkWidth) / 2;
            const watermarkY = (pageHeight - 100) - (watermarkHeight / 2);
            const GState = (doc as any).GState;
            if (GState) doc.setGState(new GState({ opacity: 0.1 }));
            doc.addImage(logoData, format, watermarkX, watermarkY, watermarkWidth, watermarkHeight, undefined, 'FAST');
            if (GState) doc.setGState(new GState({ opacity: 1 }));
        } catch (e) {
            console.error("Error adding watermark logo to PDF:", e);
        }
    }

    // Marca BORRADOR
    if (!issued) {
        const GState = (doc as any).GState;
        if (GState) doc.setGState(new GState({ opacity: 0.12 }));
        doc.setFontSize(80);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(200, 0, 0);
        doc.text('BORRADOR', pageWidth / 2, pageHeight / 2, { align: 'center', angle: 35 });
        if (GState) doc.setGState(new GState({ opacity: 1 }));
    }

    // Cabecera emisor
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(templateColor);
    doc.text(issuer.commercial_name || issuer.name, 20, y);
    y += 8;

    doc.setTextColor(0, 0, 0);
    doc.setFontSize(11);
    doc.setFont('helvetica', 'normal');
    if (issuer.commercial_name) {
        doc.text(issuer.name, 20, y);
        y += 5;
    }
    doc.text(issuer.address, 20, y);
    y += 5;
    doc.text(`NIF: ${issuer.tax_id}`, 20, y);
    y += 5;
    doc.text(issuer.email, 20, y);

    // Datos de la factura
    doc.setFontSize(16);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(templateColor);
    doc.text(isRect ? 'FACTURA RECTIFICATIVA' : 'FACTURA', pageWidth - 20, 20, { align: 'right' });
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(11);
    doc.setFont('helvetica', 'normal');
    doc.text(`Nº: ${invoice.invoice_number || 'Pendiente de emisión'}`, pageWidth - 20, 27, { align: 'right' });
    doc.text(`Fecha: ${formatDateES(invoice.issue_date)}`, pageWidth - 20, 33, { align: 'right' });
    doc.text(`Vencimiento: ${formatDateES(invoice.due_date)}`, pageWidth - 20, 39, { align: 'right' });

    y += 10;
    doc.setDrawColor(224, 224, 224);
    doc.setLineWidth(0.2);
    doc.line(20, y, pageWidth - 20, y);
    y += 8;

    // Cliente
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text('CLIENTE', 20, y, { align: 'left' });
    y += 1;

    autoTable(doc, {
        body: [
            [''],
            [cust.name],
            [cust.address],
            [`${reverseCharge ? 'NIF-IVA' : 'NIF'}: ${cust.tax_id}`],
            [cust.email],
        ],
        startY: y,
        theme: 'plain',
        tableWidth: 95,
        margin: { left: 20 },
        styles: { halign: 'left', fontSize: 11, font: 'helvetica', cellPadding: { top: 0, right: 0, bottom: 1, left: 0 } },
        didParseCell: (data) => {
            if (data.section === 'body' && data.row.index === 1) {
                data.cell.styles.fontStyle = 'bold';
            }
        }
    });
    y = doc.lastAutoTable.finalY;

    // Referencia de la rectificativa (art. 15 RD 1619/2012)
    if (isRect) {
        y += 6;
        doc.setFontSize(9.5);
        doc.setFont('helvetica', 'bold');
        const ref = rectified
            ? `Rectifica la factura Nº ${rectified.invoice_number} de fecha ${formatDateES(rectified.issue_date)}.`
            : 'Factura rectificativa.';
        doc.text(ref, 20, y);
        if (invoice.rectification_reason) {
            y += 5;
            doc.setFont('helvetica', 'normal');
            const lines = doc.splitTextToSize(`Motivo: ${invoice.rectification_reason}`, pageWidth - 40);
            doc.text(lines, 20, y);
            y += (lines.length - 1) * 4.5;
        }
    }

    // Líneas
    const tableRows: any[][] = (invoice.items || []).map(item => [
        item.description,
        item.quantity,
        formatCurrency(item.unit_price),
        formatCurrency(item.quantity * item.unit_price)
    ]);
    tableRows.unshift(['', '', '', '']);

    autoTable(doc, {
        head: [["Concepto", "Cant.", "Precio", "Total"]],
        body: tableRows,
        startY: y + 10,
        theme: 'plain',
        headStyles: { fillColor: templateColor, textColor: '#ffffff', font: 'helvetica' },
        styles: { fontSize: 10, font: 'helvetica', cellPadding: 1.5 },
        columnStyles: { 1: { halign: 'center' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
        didParseCell: (data) => {
            if (data.section === 'body') {
                if (data.row.index === 0) {
                    data.cell.styles.fillColor = '#ffffff';
                    data.cell.styles.lineWidth = 0;
                    data.cell.styles.minCellHeight = 2;
                } else {
                    data.cell.styles.fillColor = data.row.index % 2 !== 0 ? '#f2f2f2' : '#ffffff';
                }
            }
        },
    });

    const finalY = doc.lastAutoTable.finalY;

    // Totales
    const totalsData: string[][] = [
        ['Base imponible:', formatCurrency(invoice.subtotal)],
        [reverseCharge ? 'IVA (0% — ISP):' : `IVA (${Number(taxRate)}%):`, formatCurrency(invoice.tax)],
    ];
    if (irpfRate > 0 || irpfAmount !== 0) {
        totalsData.push([`Retención IRPF (${irpfRate}%):`, formatCurrency(-irpfAmount)]);
    }
    totalsData.push(['Total:', formatCurrency(invoice.total)]);
    const totalRowIndex = totalsData.length - 1;

    const bottomPosition = pageHeight - 65 - (reverseCharge ? 8 : 0);
    const totalsTableY = (finalY + 30 < bottomPosition) ? bottomPosition : finalY + 10;

    autoTable(doc, {
        body: totalsData,
        startY: totalsTableY,
        theme: 'plain',
        tableWidth: 85,
        margin: { left: pageWidth - 85 - 20 },
        styles: { overflow: 'linebreak', fontSize: 10, font: 'helvetica', cellPadding: { top: 1, right: 0, bottom: 1, left: 0 } },
        columnStyles: {
            0: { halign: 'right', fontStyle: 'normal' },
            1: { halign: 'right', fontStyle: 'bold', cellWidth: 35 }
        },
        didParseCell: (data) => {
            if (data.row.index === totalRowIndex) {
                const st = data.cell.styles as any;
                st.fontStyle = 'bold';
                st.fontSize = 11;
                st.lineWidth = { top: 0.2 };
                st.lineColor = [44, 62, 80];
                st.cellPadding = { top: 3, right: 0, bottom: 1, left: 0 };
            }
        }
    });

    // Mención obligatoria para clientes intracomunitarios (art. 6.1.m RD 1619/2012)
    if (reverseCharge) {
        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'italic');
        doc.setTextColor(60, 60, 60);
        const lines = doc.splitTextToSize(EU_REVERSE_CHARGE_NOTE, pageWidth - 40);
        doc.text(lines, 20, doc.lastAutoTable.finalY + 8);
        doc.setFont('helvetica', 'normal');
    }

    // Pie: datos fiscales y bancarios desde Ajustes / snapshot
    const bankInfoBoxY = pageHeight - 20;
    const bankInfoBoxHeight = 8;

    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 100, 100);
    const footerParts = [issuer.name, `NIF: ${issuer.tax_id}`, issuer.address, issuer.phone].filter(Boolean);
    doc.text(footerParts.join(' - '), pageWidth / 2, bankInfoBoxY - 4, { align: 'center' });

    if (issuer.iban) {
        const bankInfoText = `Transferencia/Ingreso${issuer.bank_name ? ` a ${issuer.bank_name}` : ''} IBAN ${issuer.iban}`;
        doc.setFillColor(240, 240, 240);
        doc.rect(0, bankInfoBoxY, pageWidth, bankInfoBoxHeight, 'F');
        doc.setFontSize(9);
        doc.setTextColor(0, 0, 0);
        doc.text(bankInfoText, pageWidth / 2, bankInfoBoxY + (bankInfoBoxHeight / 2) + 2, { align: 'center' });
    }

    const safeInvoiceNum = (invoice.invoice_number || 'BORRADOR').replace(/[\/\\:*?"<>|]/g, '-');
    const safeClientName = cust.name.replace(/[\/\\:*?"<>|]/g, '');
    doc.save(`${safeInvoiceNum}_${safeClientName}.pdf`);
};
