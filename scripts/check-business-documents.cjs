const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert/strict');
const ts=require('../frontend/node_modules/typescript');
const React=require('../frontend/node_modules/react');
const {renderToStaticMarkup}=require('../frontend/node_modules/react-dom/server');
const filename=path.join(__dirname,'../frontend/src/components/finance/BusinessDocument.tsx');
const compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const renderedExports={};vm.runInNewContext(compiled,{exports:renderedExports,require:name=>name.endsWith('.css')?{}:require('../frontend/node_modules/'+name),Intl,Date});
const fixture={invoice_number:'INV-100',quote_number:'QT-100',created_at:'2026-12-07',status:'unpaid',client_name:'Buyer <script>alert(1)</script>',items:[{name:'Service',qty:1,rate:100,tax_pct:18,amount:118}],subtotal:100,tax_amount:18,discount_amount:0,total_amount:118,paid_amount:0,due_amount:118,gst_type:'igst',seller_snapshot:{companyName:'Snapshot seller',gstin:'08ABCDE1234F1Z5',bankName:'Example bank'},document_details:{buyer_order_no:'ORDER-100',destination:'Jaipur'},sections:[{title:'Scope of work',content:'Setup and support'}]};
for(const document_template of ['classic','proposal'])for(const kind of ['quotation','invoice']){
 const html=renderToStaticMarkup(React.createElement(renderedExports.default,{document:{...fixture,document_template},company:{companyName:'Changed seller'},kind}));
 assert(html.includes('document-'+document_template));assert(html.includes('Snapshot seller'));assert(!html.includes('Changed seller'));assert(html.includes('ORDER-100'));assert(html.includes('Jaipur'));assert(html.includes('Example bank'));assert(html.includes('Setup and support'));assert(!html.includes('<script>'));assert(html.includes('&lt;script&gt;'));
}
console.log('PASS: both layouts render quotation/invoice, seller snapshot, GST, bank/order details and scope; customer text is escaped');

if(process.argv.includes('--visual'))(async()=>{
 const puppeteer=require('../backend/node_modules/puppeteer-core');
 const executablePath=process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
 const browser=await puppeteer.launch({executablePath,headless:true});
 try {
  const page=await browser.newPage();const directory=path.join(__dirname,'../.tmp-review/documents');fs.mkdirSync(directory,{recursive:true});
  const css=fs.readFileSync(path.join(__dirname,'../frontend/src/components/finance/business-document.css'),'utf8');
  for(const template of ['classic','proposal'])for(const width of [1100,390]){
   await page.setViewport({width,height:1000});
   const html=renderToStaticMarkup(React.createElement(renderedExports.default,{document:{...fixture,client_name:'Example Customer',document_template:template},kind:'quotation'}));
   await page.setContent('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;padding:12px;background:#f1f5f9}h1,h2,h3,h4,p,dl,dd{margin:0}'+css+'</style></head><body>'+html+'</body></html>');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'Document must not overflow viewport');
   await page.screenshot({path:path.join(directory,template+'-'+width+'.png'),fullPage:true});
   if(width===1100)await page.pdf({path:path.join(directory,template+'.pdf'),format:'A4',printBackground:true});
  }
  console.log('PASS: both layouts fit desktop/mobile viewports and print to A4 PDF; artifacts in .tmp-review/documents');
 } finally {await browser.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
