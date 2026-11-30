// Extracted original OMA QR helpers; only image transport adapted.
import networkShared from './network-shared.mjs';
export const omaQrURL=addr=>'https://api.qrserver.com/v1/create-qr-code/?size=144x144&margin=2&data=' + encodeURIComponent(addr);
export function installOmaQR(loadQrImage){
const $=id=>document.getElementById(id),getNetworkMeta=raw=>networkShared.getNetworkMeta(raw);
function currentWalletAddress() {
    try {
      const el = $('wAddress');
      const addr = el ? String(el.textContent || '').trim() : '';
      if (!addr || addr === '—') return '';
      return addr;
    } catch (_) {}
    return '';
  }

function isWalletQrAddress(addr) {
    const s = String(addr || '').trim().toLowerCase();
    const mainMeta = getNetworkMeta('mainnet');
    const testMeta = getNetworkMeta('tn10');
    const mainPrefix = mainMeta && mainMeta.addressPrefix ? String(mainMeta.addressPrefix).toLowerCase() : '';
    const testPrefix = testMeta && testMeta.addressPrefix ? String(testMeta.addressPrefix).toLowerCase() : '';
    if (!s) return false;
    return (!!mainPrefix && s.indexOf(mainPrefix) === 0) || (!!testPrefix && s.indexOf(testPrefix) === 0);
  }

function currentQrBox() {
    return document.getElementById('qrPreviewBox') || document.getElementById('walletQrPreviewBox');
  }

function krcUpdateQR(addr){
    const qrBox = currentQrBox();
    if (!qrBox) return;
    if (!isWalletQrAddress(addr)) return;
    const img = new Image();
    img.width = 144; img.height = 144; img.alt = 'Wallet QR';
    loadQrImage(img, addr);
    qrBox.setAttribute('aria-hidden', 'false');
    while (qrBox.firstChild) qrBox.removeChild(qrBox.firstChild);
    qrBox.appendChild(img);
  }

function krcRefreshQR(){
    const addr = currentWalletAddress();
    if (isWalletQrAddress(addr)) krcUpdateQR(addr);
  }

function openWalletQrModal() {
    const dialog = document.getElementById('walletQrDialog');
    const addr = currentWalletAddress();
    if (!dialog || !isWalletQrAddress(addr)) return false;
    krcUpdateQR(addr);
    try {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', 'open');
      }
      return true;
    } catch (_) {}
    return false;
  }

function closeWalletQrModal() {
    const dialog = document.getElementById('walletQrDialog');
    if (!dialog) return false;
    try {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
      return true;
    } catch (_) {}
    return false;
  }
return {openWalletQrModal,closeWalletQrModal,krcRefreshQR};
}
