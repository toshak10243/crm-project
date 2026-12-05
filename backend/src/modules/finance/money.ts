import { BadRequestException } from '@nestjs/common';

export const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
export function amount(value: unknown, name: string, maximum = 1_000_000_000): number {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(number) || number < 0 || number > maximum) throw new BadRequestException(`Invalid ${name}`);
  return roundMoney(number);
}
export function calculateDocument(items: any[], discountType = 'fixed', discountValue: unknown = 0, gstType = 'cgst_sgst', defaultRate: unknown = 18) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 200) throw new BadRequestException('Add between 1 and 200 line items');
  if (!['fixed', 'percentage'].includes(discountType) || !['cgst_sgst', 'igst', 'none'].includes(gstType)) throw new BadRequestException('Invalid discount or GST type');
  const fallbackTax = amount(defaultRate, 'GST rate', 100);
  const lines = items.map(item => {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 500) throw new BadRequestException('Each item needs a name');
    const qty = amount(item.qty, 'quantity', 1_000_000);
    if (qty <= 0) throw new BadRequestException('Quantity must be positive');
    const rate = amount(item.rate, 'rate');
    const tax = gstType === 'none' ? 0 : amount(item.tax_pct ?? fallbackTax, 'tax rate', 100);
    return { ...item, qty, rate, tax_pct: tax, base: roundMoney(qty * rate) };
  });
  const subtotal = roundMoney(lines.reduce((sum, line) => sum + line.base, 0));
  if (!Number.isFinite(subtotal) || subtotal > 1_000_000_000_000) throw new BadRequestException('Document amount exceeds the supported limit');
  const value = amount(discountValue, 'discount', discountType === 'percentage' ? 100 : subtotal);
  const discount = roundMoney(discountType === 'percentage' ? subtotal * value / 100 : value);
  let allocated = 0;
  let taxAmount = 0;
  const result = lines.map((line, index) => {
    const part = index === lines.length - 1 ? roundMoney(discount - allocated) : roundMoney(subtotal ? discount * line.base / subtotal : 0);
    allocated = roundMoney(allocated + part);
    const taxable = roundMoney(line.base - part);
    const tax = roundMoney(taxable * line.tax_pct / 100);
    taxAmount = roundMoney(taxAmount + tax);
    const { base: _base, ...item } = line;
    return { ...item, taxable_amount: taxable, discount_amount: part, tax_amount: tax, amount: roundMoney(taxable + tax) };
  });
  return { items: result, subtotal, taxAmount, discountAmount: discount, totalAmount: roundMoney(subtotal - discount + taxAmount) };
}
