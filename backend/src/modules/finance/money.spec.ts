import { calculateDocument, amount } from './money';

describe('financial input and GST calculation', () => {
  const items = [{ name: 'Consulting', qty: 2, rate: 500, tax_pct: 18 }];
  it('applies a discount before tax', () => {
    const total = calculateDocument(items,'percentage',10,'igst');
    expect(total.subtotal).toBe(1000);
    expect(total.discountAmount).toBe(100);
    expect(total.taxAmount).toBe(162);
    expect(total.totalAmount).toBe(1062);
  });
  it('allocates mixed-rate discounts with consistent line totals', () => {
    const total = calculateDocument([...items,{name:'Product',qty:1,rate:300,tax_pct:5}],'fixed',99.99);
    expect(total.items.reduce((sum,item)=>sum+item.amount,0)).toBeCloseTo(total.totalAmount,2);
    expect(total.items.reduce((sum,item)=>sum+item.discount_amount,0)).toBeCloseTo(99.99,2);
  });
  it('does not charge GST when explicitly disabled', () => expect(calculateDocument(items,'fixed',0,'none').taxAmount).toBe(0));
  it.each([NaN,Infinity,-1,undefined,null,{},'invalid'])('rejects invalid payment input %s', value => expect(()=>amount(value,'payment')).toThrow());
  it('rejects zero quantity instead of silently changing it to one', () => expect(()=>calculateDocument([{...items[0],qty:0}])).toThrow());
  it('rejects discounts above the subtotal', () => expect(()=>calculateDocument(items,'fixed',1001)).toThrow());
  it('rejects percentage discounts above 100', () => expect(()=>calculateDocument(items,'percentage',101)).toThrow());
  it('rejects empty documents', () => expect(()=>calculateDocument([])).toThrow());
  it('rejects negative rates', () => expect(()=>calculateDocument([{...items[0],rate:-10}])).toThrow());
});
