import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

// Thai first, English toggle (spec section 6). Strings are bundled (no runtime fetch), so
// the app shell works offline and adds no extra request on the line's Wi-Fi.
const th = {
  appName: 'BagCheck',
  tagline: 'บันทึกรูปหลักฐานการบรรจุตาม Lot No.',
  lotNo: 'Lot No.',
  lotPlaceholder: 'สแกนหรือพิมพ์ Lot No.',
  lotInvalid: 'รูปแบบ Lot No. ไม่ถูกต้อง (A-Z, 0-9, - จำนวน 6–30 ตัว)',
  lotOk: 'รูปแบบถูกต้อง',
  next: 'ถัดไป',
  scan: 'สแกน',
  apiStatus: 'สถานะระบบ',
  apiOk: 'พร้อมใช้งาน',
  apiDown: 'เชื่อมต่อไม่ได้',
  apiChecking: 'กำลังตรวจสอบ…',
  offline: 'ออฟไลน์: ยังบันทึกไม่ได้จนกว่าจะเชื่อมต่ออีกครั้ง',
  language: 'English',
  comingSoon: 'หน้านี้จะพร้อมใน M4',
} as const;

const en: Record<keyof typeof th, string> = {
  appName: 'BagCheck',
  tagline: 'Bagging evidence photos per Lot No.',
  lotNo: 'Lot No.',
  lotPlaceholder: 'Scan or type a Lot No.',
  lotInvalid: 'Invalid Lot No. (A-Z, 0-9, -, 6–30 characters)',
  lotOk: 'Format OK',
  next: 'Next',
  scan: 'Scan',
  apiStatus: 'System status',
  apiOk: 'Online',
  apiDown: 'Unreachable',
  apiChecking: 'Checking…',
  offline: 'Offline: saving is blocked until you reconnect',
  language: 'ภาษาไทย',
  comingSoon: 'This screen arrives in M4',
};

void i18n.use(initReactI18next).init({
  resources: { th: { translation: th }, en: { translation: en } },
  lng: 'th',
  fallbackLng: 'th',
  interpolation: { escapeValue: false },
});

export default i18n;
