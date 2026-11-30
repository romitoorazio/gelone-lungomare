import React, { useEffect, useMemo, useState } from "react";
import { EMAIL_POLICY_DEFAULTS, EMAIL_POLICY_DOC, normalizeEmailPolicy } from "../api/_emailPolicy.mjs";
import { canEditBookingDates, rescheduleBooking } from "./booking-date-edit.mjs";
import { canConfirmManualBlock, confirmManualBlock } from "./confirm-manual-block.mjs";
import { planningRange, planningCell, nextCalendarDay } from "./pms-planning.mjs";
import { buildReconciliation, reconciliationFingerprint, calculateBookingEconomy, summarizeEconomy } from "./pms-economy.mjs";
import {
  getIdToken,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  addDoc,
  collection,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  runTransaction,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import {
  Building2,
  CalendarDays,
  Copy,
  ImagePlus,
  CreditCard,
  Lock,
  LogOut,
  Mail,
  MessageCircle,
  Plus,
  RefreshCcw,
  Save,
  Search,
  Star,
  Trash2,
  ShieldCheck,
  Wifi,
} from "lucide-react";
import { auth, db, ADMIN_EMAILS, UNIT_ID } from "./firebase";
import { DEFAULT_UNIT, DEFAULT_UNITS, normalizeUnit, sanitizeUnitId } from "./units";

const defaultSettings = {
  checkInTime: "15:00",
  checkOutTime: "10:00",
  maxGuests: 2,
  wifiName: "lunarossa",
  wifiPassword: "gelone123",
  bookingIcalUrl: "",
  airbnbIcalUrl: "",
  welcomateUrl:
    "https://welcomate.it/guest/property/27a6597b-6fd5-4abe-84f7-bdabed6898c4?ota=DIRECT",
  notificationEmail: "info@gelone.it",
  nightlyRate: 70,
  cleaningFee: 0,
  minimumNights: 1,
  depositPercent: 30,
  directRateText: "Miglior tariffa prenotando dal sito",
  directPaymentEnabled: false,
};

const CLOUDINARY_CLOUD_NAME = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME || "dnpbz05pr";
const CLOUDINARY_UPLOAD_PRESET = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET || "gelone_units";
const CLOUDINARY_WIDGET_SCRIPT_ID = "cloudinary-upload-widget-script";
const CLOUDINARY_WIDGET_SCRIPT_URL = "https://upload-widget.cloudinary.com/latest/global/all.js";

function loadCloudinaryWidgetScript() {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Browser non disponibile."));
  }

  if (window.cloudinary?.createUploadWidget) {
    return Promise.resolve(window.cloudinary);
  }

  return new Promise((resolve, reject) => {
    const existingScript = document.getElementById(CLOUDINARY_WIDGET_SCRIPT_ID);

    if (existingScript) {
      existingScript.addEventListener("load", () => resolve(window.cloudinary), { once: true });
      existingScript.addEventListener("error", () => reject(new Error("Widget Cloudinary non caricato.")), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.id = CLOUDINARY_WIDGET_SCRIPT_ID;
    script.src = CLOUDINARY_WIDGET_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (window.cloudinary?.createUploadWidget) {
        resolve(window.cloudinary);
      } else {
        reject(new Error("Widget Cloudinary non disponibile dopo il caricamento."));
      }
    };
    script.onerror = () => reject(new Error("Impossibile caricare il widget Cloudinary."));
    document.body.appendChild(script);
  });
}

const sourceOptions = [
  { value: "manual", label: "Manuale" },
  { value: "direct_site", label: "Sito diretto" },
  { value: "booking", label: "Booking" },
  { value: "booking_ical", label: "Booking iCal" },
  { value: "airbnb", label: "Airbnb" },
  { value: "airbnb_ical", label: "Airbnb iCal" },
];

const statusOptions = [
  { value: "pending_direct", label: "Richiesta sito" },
  { value: "confirmed_direct", label: "Confermata" },
  { value: "pending", label: "Richiesta" },
  { value: "booking", label: "Booking" },
  { value: "imported_ical", label: "Importata iCal" },
  { value: "blocked", label: "Bloccata" },
  { value: "cancelled", label: "Cancellata" },
];

const paymentOptions = [
  { value: "unpaid", label: "Non pagato" },
  { value: "pending", label: "Link creato / in attesa pagamento" },
  { value: "deposit_paid", label: "Caparra pagata" },
  { value: "paid", label: "Pagato" },
  { value: "failed", label: "Pagamento fallito" },
  { value: "expired", label: "Link scaduto" },
  { value: "refunded", label: "Rimborsato" },
];

const welcomateOptions = [
  { value: "to_send", label: "Da inviare" },
  { value: "sent", label: "Inviato" },
  { value: "completed", label: "Compilato" },
  { value: "missing", label: "Mancano dati" },
  { value: "not_needed", label: "Non necessario" },
];

function toDateInputValue(date) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return localDate.toISOString().slice(0, 10);
}

function getToday() {
  return toDateInputValue(new Date());
}

function parseDateAsUTC(dateString) {
  const [year, month, day] = String(dateString || "")
    .split("-")
    .map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function getNightDates(checkIn, checkOut) {
  const nights = [];
  if (!checkIn || !checkOut) return nights;

  const cursor = parseDateAsUTC(checkIn);
  const end = parseDateAsUTC(checkOut);

  while (cursor < end) {
    nights.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return nights;
}

function formatDate(dateString) {
  if (!dateString) return "-";
  const [year, month, day] = dateString.split("-");
  return `${day}/${month}/${year}`;
}

function formatDateTime(value) {
  if (!value) return "-";

  try {
    const date =
      typeof value.toDate === "function" ? value.toDate() : new Date(value);
    return date.toLocaleString("it-IT", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "-";
  }
}

function formatStripeLinkPreview(url) {
  const cleanUrl = String(url || "").replace(/^https?:\/\//, "");
  if (!cleanUrl) return "-";
  return cleanUrl.length > 80 ? cleanUrl.slice(0, 80) + "..." : cleanUrl;
}

function formatEuro(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "-";

  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
  }).format(number);
}

function getNightsCount(checkIn, checkOut) {
  return getNightDates(checkIn, checkOut).length;
}

function getSourceLabel(source) {
  return sourceOptions.find((item) => item.value === source)?.label || source || "-";
}

function getStatusLabel(status) {
  return statusOptions.find((item) => item.value === status)?.label || status || "-";
}

function getPaymentLabel(paymentStatus) {
  return (
    paymentOptions.find((item) => item.value === paymentStatus)?.label ||
    "Non pagato"
  );
}

function getWelcomateLabel(welcomateStatus) {
  return (
    welcomateOptions.find((item) => item.value === welcomateStatus)?.label ||
    "Da inviare"
  );
}

function getWelcomateClass(welcomateStatus) {
  if (welcomateStatus === "completed") {
    return "border-green-200 bg-green-50 text-green-900";
  }

  if (welcomateStatus === "sent") {
    return "border-blue-200 bg-blue-50 text-blue-900";
  }

  if (welcomateStatus === "missing") {
    return "border-red-200 bg-red-50 text-red-900";
  }

  if (welcomateStatus === "not_needed") {
    return "border-slate-200 bg-slate-100 text-slate-900";
  }

  return "border-amber-200 bg-amber-50 text-amber-900";
}

function getStatusClass(status) {
  if (status === "confirmed_direct" || status === "booking") {
    return "border-green-200 bg-green-50 text-green-900";
  }

  if (status === "pending_direct" || status === "pending") {
    return "border-amber-200 bg-amber-50 text-amber-900";
  }

  if (status === "blocked") {
    return "border-slate-200 bg-slate-100 text-slate-900";
  }

  if (status === "cancelled") {
    return "border-red-200 bg-red-50 text-red-900";
  }

  return "border-[#e4d8c2] bg-[#faf6ee] text-[#0a1d35]";
}

function normalizePhoneForWhatsApp(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";

  if (digits.startsWith("39")) return digits;
  return `39${digits}`;
}

function cleanMoneyValue(value) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(String(value).replace(",", "."));
  return Number.isFinite(number) ? number : null;
}

async function copyToClipboard(text) {
  const value = String(text || "");

  if (navigator?.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (err) {
      console.warn("Clipboard API non disponibile:", err);
    }
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const copied = document.execCommand("copy");
    document.body.removeChild(textarea);
    return copied;
  } catch (err) {
    console.warn("Fallback copia non riuscito:", err);
    return false;
  }
}

function buildWhatsAppMessage(booking, settings) {
  const name = booking.guestName || "ospite";
  const checkIn = formatDate(booking.checkIn);
  const checkOut = formatDate(booking.checkOut);

  return encodeURIComponent(
    `Ciao ${name}, ti contatto da Gelone Lungomare per la tua richiesta dal ${checkIn} al ${checkOut}. ` +
      `Per completare la prenotazione ti invio le informazioni e il link per la registrazione ospiti. ` +
      `${settings?.welcomateUrl ? `Link dati ospiti: ${settings.welcomateUrl}` : ""}`
  );
}

function buildWelcomateText(booking, settings) {
  const name = booking.guestName || "";
  const checkIn = formatDate(booking.checkIn);
  const checkOut = formatDate(booking.checkOut);
  const link = settings?.welcomateUrl || defaultSettings.welcomateUrl;

  return `Ciao ${name},

grazie per aver scelto Gelone Lungomare.

Per velocizzare il check-in e completare la registrazione obbligatoria degli ospiti per Polizia di Stato / Alloggiati Web e ISTAT, ti chiediamo di compilare il modulo online prima dell'arrivo tramite questo link sicuro:

${link}

Nel modulo inserisci esattamente queste date della prenotazione:

Arrivo: ${checkIn}
Partenza: ${checkOut}

Grazie,
Orazio
Gelone Lungomare`;
}



function formatGuestDisplayName(value) {
  const cleaned = String(value || "ospite").replace(/\s+/g, " ").trim();

  return cleaned.replace(/\bdi natale\b/gi, "Di Natale");
}

function buildAccessInstructionsText(booking, settings, selectedUnit, accessForm = {}) {
  if (!booking) return "";

  const name = formatGuestDisplayName(booking.guestName || "ospite");
  const unitName =
    selectedUnit?.publicName ||
    selectedUnit?.name ||
    booking.unitName ||
    "Gelone Lungomare";
  const checkIn = formatDate(booking.checkIn);
  const checkOut = formatDate(booking.checkOut);
  const checkInTime = settings?.checkInTime || defaultSettings.checkInTime;
  const checkOutTime = settings?.checkOutTime || defaultSettings.checkOutTime;
  const address = accessForm.address || "Via Pascoli 1, Gela";
  const location =
    accessForm.location ||
    "La cassetta esterna si trova vicino all'ingresso.";
  const code = String(accessForm.code || "").trim();
  const note =
    accessForm.note ||
    "Dopo aver preso le chiavi, richiudi bene la cassetta e mescola i numeri.";
  const wifiName = settings?.wifiName || defaultSettings.wifiName;
  const wifiPassword = settings?.wifiPassword || defaultSettings.wifiPassword;

  return [
    `Ciao ${name},`,
    "",
    `ti invio le istruzioni per accedere a ${unitName}.`,
    "",
    `Arrivo: ${checkIn} dalle ore ${checkInTime}`,
    `Partenza: ${checkOut} entro le ore ${checkOutTime}`,
    address ? `Indirizzo: ${address}` : "",
    "",
    "Modalit\u00e0 di ingresso:",
    location,
    code
      ? `Codice cassetta chiavi: ${code}`
      : "Codice cassetta chiavi: da comunicare dalla struttura.",
    "",
    note,
    wifiName || wifiPassword ? "\nWi-Fi:" : "",
    wifiName ? `Nome rete: ${wifiName}` : "",
    wifiPassword ? `Password: ${wifiPassword}` : "",
    "",
    "Per qualsiasi problema chiamami o scrivimi su WhatsApp.",
    "Orazio",
    "Gelone Lungomare",
  ]
    .filter(Boolean)
    .join("\n");
}

function createUnitForm(unit = DEFAULT_UNIT) {
  const normalized = normalizeUnit(unit);

  return {
    id: normalized.id,
    name: normalized.name,
    publicName: normalized.publicName,
    description: normalized.description || "",
    maxGuests: String(normalized.maxGuests || 2),
    bedrooms: String(normalized.bedrooms || 1),
    bathrooms: String(normalized.bathrooms || 1),
    hasKitchen: Boolean(normalized.hasKitchen),
    cin: normalized.cin || "",
    cir: normalized.cir || "",
    active: Boolean(normalized.active),
    publicVisible: Boolean(normalized.publicVisible),
    welcomateEnabled: Boolean(normalized.welcomateEnabled),
    bookingUrl: normalized.bookingUrl || "",
    airbnbUrl: normalized.airbnbUrl || "",
    icalPath: normalized.icalPath || `/api/ical/${normalized.id}`,
    sortOrder: String(normalized.sortOrder || 999),
    photos: Array.isArray(normalized.photos) ? normalized.photos : [],
  };
}

function LoginScreen() {
  const [email, setEmail] = useState("romitoorazio@gmail.com");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleLogin(event) {
    event.preventDefault();
    setError("");

    if (!email || !password) {
      setError("Inserisci email e password.");
      return;
    }

    try {
      setLoading(true);
      await signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      setError("Accesso non riuscito. Controlla email e password.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#faf6ee] px-5 py-10 text-[#0a1d35]">
      <div className="mx-auto max-w-md rounded-[2rem] border border-[#e4d8c2] bg-white p-8 shadow-sm">
        <div className="mb-8">
          <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
            Admin PMS
          </p>
          <h1 className="mt-3 font-serif text-4xl">Gelone Lungomare</h1>
          <p className="mt-3 leading-7 text-[#555]">
            Accedi per gestire prenotazioni, blocchi date, pagamenti e
            impostazioni della struttura.
          </p>
        </div>

        <form onSubmit={handleLogin} className="space-y-4">
          <label className="block">
            <span className="mb-2 block text-sm font-semibold">Email admin</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4 outline-none focus:border-[#9b6b25]"
            />
          </label>

          <label className="block">
            <span className="mb-2 block text-sm font-semibold">Password</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4 outline-none focus:border-[#9b6b25]"
            />
          </label>

          {error && (
            <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-red-800">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white transition hover:bg-[#132f52] disabled:opacity-60"
          >
            <Lock size={18} />
            {loading ? "Accesso..." : "Entra"}
          </button>
        </form>
      </div>
    </main>
  );
}

function StatCard({ title, value, icon: Icon, subtitle }) {
  return (
    <div className="rounded-2xl border border-[#e4d8c2] bg-white p-5 shadow-sm">
      <Icon className="text-[#9b6b25]" size={28} />
      <p className="mt-3 text-sm uppercase tracking-[0.2em] text-[#9b6b25]">
        {title}
      </p>
      <p className="mt-2 text-3xl font-bold text-[#0a1d35]">{value}</p>
      {subtitle && <p className="mt-1 text-sm text-[#666]">{subtitle}</p>}
    </div>
  );
}

function TabButton({ active, onClick, children }) {
  return (
    <button
      onClick={onClick}
      className={`select-none rounded-full px-5 py-3 font-bold shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9b6b25] ${
        active
          ? "bg-[#0a1d35] text-white ring-2 ring-[#9b6b25]/30"
          : "bg-white text-[#0a1d35]"
      }`}
    >
      {children}
    </button>
  );
}

function Pill({ children, className = "" }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-bold ${className}`}
    >
      {children}
    </span>
  );
}

function SmallButton({ children, onClick, className = "", type = "button", disabled }) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex select-none items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-bold shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9b6b25] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:shadow-sm disabled:active:scale-100 ${className}`}
    >
      {children}
    </button>
  );
}

function DetailRow({ label, value }) {
  return (
    <div className="rounded-2xl bg-[#faf6ee] p-4">
      <p className="text-xs uppercase tracking-[0.18em] text-[#9b6b25]">{label}</p>
      <p className="mt-1 font-semibold text-[#0a1d35]">{value || "-"}</p>
    </div>
  );
}

function FormField({ label, children }) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-semibold">{label}</span>
      {children}
    </label>
  );
}

export default function Admin() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [bookings, setBookings] = useState([]);
  const [allBookings, setAllBookings] = useState([]);
  const [plannerBookingsVerified, setPlannerBookingsVerified] = useState(false);
  const [calendarLoaded, setCalendarLoaded] = useState({ units: false, bookings: false });
  const [units, setUnits] = useState(DEFAULT_UNITS);
  const [unitForm, setUnitForm] = useState(() => createUnitForm(DEFAULT_UNIT));
  const [settings, setSettings] = useState(defaultSettings);
  const [activeTab, setActiveTab] = useState("dashboard");
  const [selectedUnitId, setSelectedUnitId] = useState(UNIT_ID);
  const [selectedBookingId, setSelectedBookingId] = useState("");
  const [bookingDetailFeedback, setBookingDetailFeedback] = useState(null);
  const [bookingDetailSaving, setBookingDetailSaving] = useState(false);
  const [bookingSearch, setBookingSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [settingsSavedAt, setSettingsSavedAt] = useState("");
  const [syncLoading, setSyncLoading] = useState(false);
  const [backupLoading, setBackupLoading] = useState(false);
  const [dailyBackup, setDailyBackup] = useState(null);
  const [syncResult, setSyncResult] = useState(null);
  const [emailPolicy,setEmailPolicy] = useState(EMAIL_POLICY_DEFAULTS);
  const [emailPolicyReady,setEmailPolicyReady] = useState(false);
  const [emailPolicySaving,setEmailPolicySaving] = useState(false);
  const [syncSettingsLoadedUnit,setSyncSettingsLoadedUnit] = useState("");
  const [syncLogs, setSyncLogs] = useState([]);
  const [siteVisits, setSiteVisits] = useState([]);
  const [cleanupLoading, setCleanupLoading] = useState(false);
  const [cleanupResult, setCleanupResult] = useState(null);
  const [manualCopy, setManualCopy] = useState({ title: "", text: "" });
  const [accessForm, setAccessForm] = useState({
    code: "",
    address: "Via Pascoli 1, Gela",
    location: "La cassetta esterna si trova vicino all'ingresso.",
    note: "Dopo aver preso le chiavi, richiudi bene la cassetta e mescola i numeri.",
  });

  const [photoUploading, setPhotoUploading] = useState(false);
  const [activityLogs, setActivityLogs] = useState([]);
  const [internalRecords, setInternalRecords] = useState([]);
  const [economyPeriod, setEconomyPeriod] = useState("all");
  const [reconciliationBusy, setReconciliationBusy] = useState(false);
  const [reconciliationFilter, setReconciliationFilter] = useState("all");
  const [economyDateFrom, setEconomyDateFrom] = useState("");
  const [economyDateTo, setEconomyDateTo] = useState("");
  const [internalRecordForm, setInternalRecordForm] = useState({
    category: "nota",
    title: "",
    note: "",
    priority: "Media",
    dueDate: "",
    linkedBookingId: "",
  });

  const [detailForm, setDetailForm] = useState({
    guestName: "",
    guestEmail: "",
    guestPhone: "",
    checkIn: "",
    checkOut: "",
    totalPrice: "",
    depositAmount: "",
    paymentStatus: "unpaid",
    welcomateStatus: "to_send",
    notes: "",
    internalNotes: "",
  });

  const [newBooking, setNewBooking] = useState({
    guestName: "",
    guestEmail: "",
    guestPhone: "",
    checkIn: getToday(),
    checkOut: "",
    guests: 2,
    source: "manual",
    status: "confirmed_direct",
    totalPrice: "",
    depositAmount: "",
    paymentStatus: "unpaid",
    welcomateStatus: "to_send",
    notes: "",
  });

  const [blockForm, setBlockForm] = useState({
    checkIn: getToday(),
    checkOut: "",
    notes: "",
  });

  const selectedUnit =
    units.find((unit) => unit.id === selectedUnitId) || DEFAULT_UNITS[0];

  const selectedBooking = useMemo(
    () => bookings.find((booking) => booking.id === selectedBookingId) || null,
    [bookings, selectedBookingId]
  );

  const accessInstructionsText = useMemo(
    () =>
      selectedBooking
        ? buildAccessInstructionsText(selectedBooking, settings, selectedUnit, accessForm)
        : "",
    [selectedBooking, settings, selectedUnit, accessForm]
  );

  useEffect(() => {
    setAccessForm((current) => ({
      ...current,
      code: "",
    }));
  }, [selectedBookingId]);

  function scrollToBookingSection(sectionId) {
    window.setTimeout(() => {
      const element = document.getElementById(sectionId);
      if (element) {
        element.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 100);
  }

  function openBookingFromDashboard(booking, targetTab = "calendar") {
    if (booking?.id) {
      setSelectedBookingId(booking.id);
      setMessage(
        booking.guestName
          ? "Aperta prenotazione: " + booking.guestName
          : "Prenotazione selezionata."
      );
    } else {
      setMessage("Sezione aperta.");
    }

    setActiveTab(targetTab);
  }

  const isAdmin = user?.email && ADMIN_EMAILS.includes(user.email);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser || null);
      setAuthReady(true);
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!isAdmin) return undefined;

    const unsubscribeUnits = onSnapshot(
      doc(db, "settings", "units"),
      (snapshot) => {
        const items = Array.isArray(snapshot.data()?.items)
          ? snapshot.data().items
          : [];

        const rows = items
          .map((item) => normalizeUnit(item))
          .sort((a, b) => {
            if ((a.sortOrder || 999) === (b.sortOrder || 999)) {
              return a.name.localeCompare(b.name);
            }
            return (a.sortOrder || 999) - (b.sortOrder || 999);
          });

        const nextUnits = rows.length > 0 ? rows : DEFAULT_UNITS;
        setUnits(nextUnits);
        setCalendarLoaded((prev) => ({ ...prev, units: true }));
        setSelectedUnitId((current) =>
          nextUnits.some((unit) => unit.id === current) ? current : UNIT_ID
        );
      },
      (err) => {
        console.error("Errore lettura unità:", err);
        setCalendarLoaded((prev) => ({ ...prev, units: false }));
        setUnits(DEFAULT_UNITS);
        setError("ATTENZIONE: elenco alloggi non caricato. Il calendario potrebbe essere incompleto e non va usato per decidere la disponibilità.");
      }
    );

    return () => unsubscribeUnits();
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return undefined;

    const allBookingsQuery = query(
      collection(db, "bookings"),
      orderBy("checkIn", "asc")
    );

    setPlannerBookingsVerified(false);
    const unsubscribeAllBookings = onSnapshot(
      allBookingsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        setPlannerBookingsVerified(!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites);
        const rows = snapshot.docs.map((item) => ({
          id: item.id,
          ...item.data(),
        }));

        setAllBookings(rows);
        setCalendarLoaded((prev) => ({ ...prev, bookings: true }));
      },
      (err) => {
        setPlannerBookingsVerified(false);
        console.error("Errore lettura prenotazioni globali:", err);
        setCalendarLoaded((prev) => ({ ...prev, bookings: false }));
        setAllBookings([]);
        setError("ATTENZIONE: prenotazioni globali non caricate. Le disponibilità nel calendario non sono affidabili.");
      }
    );

    return () => unsubscribeAllBookings();
  }, [isAdmin]);

  useEffect(() => {
    setUnitForm(createUnitForm(selectedUnit));
  }, [selectedUnitId, units]);

  useEffect(() => {
    if (!isAdmin) return undefined;

    const bookingsQuery = query(
      collection(db, "bookings"),
      orderBy("checkIn", "asc")
    );

    const unsubscribeBookings = onSnapshot(
      bookingsQuery,
      (snapshot) => {
        const rows = snapshot.docs
          .map((item) => ({
            id: item.id,
            ...item.data(),
          }))
          .filter((item) => (item.unitId || UNIT_ID) === selectedUnitId);
        setBookings(rows);
      },
      (err) => {
        console.error("Errore lettura prenotazioni:", err);
        setError(
          "Non riesco a leggere le prenotazioni. Controlla indici e regole Firestore."
        );
      }
    );

    const publicSettingsDocId = selectedUnitId === UNIT_ID ? "pms" : `pms_${selectedUnitId}`;
    const privateSettingsDocId = selectedUnitId === UNIT_ID ? "pms" : selectedUnitId;

    setSyncSettingsLoadedUnit("");
    setSyncResult(null);
    setSettings(defaultSettings);

    const unsubscribeSettings = onSnapshot(doc(db, "settings", publicSettingsDocId), (snap) => {
      if (snap.exists()) {
        setSettings((currentSettings) => ({
          ...defaultSettings,
          ...currentSettings,
          ...snap.data(),
        }));
      }
    });

    const unsubscribePrivateSettings = onSnapshot(
      doc(db, "privateSettings", privateSettingsDocId),
      (snap) => {
        setSyncSettingsLoadedUnit(selectedUnitId);
        if (snap.exists()) {
          setSettings((currentSettings) => ({
            ...defaultSettings,
            ...currentSettings,
            bookingIcalAuthorized: snap.data().bookingIcalAuthorized,
            bookingIcalAutomatic: snap.data().bookingIcalAutomatic,
            airbnbIcalAuthorized: snap.data().airbnbIcalAuthorized,
            airbnbIcalAutomatic: snap.data().airbnbIcalAutomatic,
            bookingIcalUrl: snap.data().bookingIcalUrl || "",
            airbnbIcalUrl: snap.data().airbnbIcalUrl || "",
            welcomateUrl:
              snap.data().welcomateUrl ||
              currentSettings.welcomateUrl ||
              defaultSettings.welcomateUrl,
            notificationEmail:
              snap.data().notificationEmail ||
              currentSettings.notificationEmail ||
              defaultSettings.notificationEmail,
          }));
        }
      }
    );

    return () => {
      unsubscribeBookings();
      unsubscribeSettings();
      unsubscribePrivateSettings();
    };
  }, [isAdmin, selectedUnitId]);

  useEffect(() => {
    if (!selectedBooking) {
      setDetailForm({
        guestName: "",
        guestEmail: "",
        guestPhone: "",
        checkIn: "",
        checkOut: "",
        totalPrice: "",
        depositAmount: "",
        paymentStatus: "unpaid",
        notes: "",
        internalNotes: "",
      });
      return;
    }

    setDetailForm({
      guestName: selectedBooking.guestName || "",
      guestEmail: selectedBooking.guestEmail || "",
      guestPhone: selectedBooking.guestPhone || "",
      checkIn: selectedBooking.checkIn || "",
      checkOut: selectedBooking.checkOut || "",
      totalPrice:
        selectedBooking.totalPrice === null || selectedBooking.totalPrice === undefined
          ? ""
          : String(selectedBooking.totalPrice),
      depositAmount:
        selectedBooking.depositAmount === null ||
        selectedBooking.depositAmount === undefined
          ? ""
          : String(selectedBooking.depositAmount),
      paymentStatus: selectedBooking.paymentStatus || "unpaid",
      welcomateStatus: selectedBooking.welcomateStatus || "to_send",
      notes: selectedBooking.notes || "",
      internalNotes: selectedBooking.internalNotes || "",
    });
  }, [selectedBookingId, selectedBooking?.updatedAt]);

  // Risolve il nome dell'alloggio per ogni riga, indipendentemente dal filtro.
  const bookingUnitNames = useMemo(
    () => new Map(units.map((unit) => [unit.id, unit.name || unit.publicName || unit.id])),
    [units]
  );
  function bookingUnitLabel(booking) {
    const id = sanitizeUnitId(booking?.unitId || UNIT_ID) || UNIT_ID;
    return bookingUnitNames.get(id) ||
      booking?.unitName ||
      (id === UNIT_ID ? DEFAULT_UNIT.name : id);
  }

  const filteredBookings = useMemo(() => {
    const text = bookingSearch.trim().toLowerCase();
    const today = getToday();

    return bookings.filter((booking) => {
      const checkOut = String(booking.checkOut || "");
      const isPastBooking = checkOut && checkOut <= today;

      if (statusFilter === "active") {
        if (booking.status === "cancelled") return false;
        if (isPastBooking) return false;
      }

      if (statusFilter !== "all" && statusFilter !== "active") {
        if ((booking.status || "") !== statusFilter) return false;
      }

      if (sourceFilter !== "all" && (booking.source || "") !== sourceFilter) {
        return false;
      }

      if (!text) return true;

      return [
        booking.guestName,
        bookingUnitLabel(booking),
        booking.guestEmail,
        booking.guestPhone,
        booking.checkIn,
        booking.checkOut,
        booking.source,
        booking.status,
        booking.welcomateStatus,
        booking.notes,
        booking.internalNotes,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(text);
    });
  }, [bookings, bookingSearch, sourceFilter, statusFilter, bookingUnitNames]);

  const visibleActivityLogs = useMemo(() => {
    return activityLogs
      .filter((item) => !item.unitId || item.unitId === selectedUnitId)
      .slice(0, 80);
  }, [activityLogs, selectedUnitId]);

  const visibleSyncLogs = useMemo(() => {
    return syncLogs
      .filter((item) => !item.unitId || item.unitId === selectedUnitId)
      .slice(0, 20);
  }, [syncLogs, selectedUnitId]);

  const latestAutomaticSyncLog = useMemo(() => {
    return visibleSyncLogs.find((item) => item.source === "vercel_cron") || null;
  }, [visibleSyncLogs]);

  const latestManualSyncLog = useMemo(() => {
    return visibleActivityLogs.find((item) => item.action === "synced_calendars") || null;
  }, [visibleActivityLogs]);

  const visibleInternalRecords = useMemo(() => {
    return internalRecords
      .filter((item) => !item.unitId || item.unitId === selectedUnitId)
      .slice(0, 120);
  }, [internalRecords, selectedUnitId]);

  const internalRecordStats = useMemo(() => {
    const today = getToday();
    const urgentLimitDate = parseDateAsUTC(today);
    urgentLimitDate.setUTCDate(urgentLimitDate.getUTCDate() + 7);
    const urgentLimit = urgentLimitDate.toISOString().slice(0, 10);

    const openRecords = visibleInternalRecords.filter((item) => item.status !== "closed");
    const closedRecords = visibleInternalRecords.filter((item) => item.status === "closed");
    const highPriority = openRecords.filter((item) => item.priority === "Alta");
    const dueSoon = openRecords.filter((item) => {
      const dueDate = String(item.dueDate || "");
      return dueDate && dueDate <= urgentLimit;
    });

    return {
      open: openRecords.length,
      closed: closedRecords.length,
      highPriority: highPriority.length,
      dueSoon: dueSoon.length,
    };
  }, [visibleInternalRecords]);

  useEffect(() => {
    if (!isAdmin) return undefined;

    const activityLogsQuery = query(
      collection(db, "maintenanceLogs"),
      orderBy("createdAt", "desc")
    );

    const unsubscribeActivityLogs = onSnapshot(
      activityLogsQuery,
      (snapshot) => {
        const rows = snapshot.docs.map((item) => ({
          id: item.id,
          ...item.data(),
        }));

        const adminRows = rows
          .filter((item) => item.type === "admin_activity")
          .slice(0, 120);

        const recordRows = rows
          .filter((item) => item.type === "internal_record")
          .slice(0, 160);

        const syncRows = rows
          .filter((item) => item.type === "calendar_sync")
          .slice(0, 80);

        const siteVisitRows = rows
          .filter((item) => item.type === "site_visit")
          .sort((a, b) => String(b.hourKey || "").localeCompare(String(a.hourKey || "")))
          .slice(0, 300);

        setActivityLogs(adminRows);
        setInternalRecords(recordRows);
        setSyncLogs(syncRows);
        setSiteVisits(siteVisitRows);
      },
      (err) => {
        console.warn("Log attività non caricati:", err);
        setActivityLogs([]);
        setInternalRecords([]);
        setSyncLogs([]);
        setSiteVisits([]);
      }
    );

    return () => unsubscribeActivityLogs();
  }, [isAdmin, selectedUnitId]);

  const stats = useMemo(() => {
    const today = getToday();
    const active = bookings.filter((item) => {
      const checkOut = String(item.checkOut || "");
      return item.status !== "cancelled" && (!checkOut || checkOut > today);
    });
    const confirmed = active.filter((item) =>
      ["confirmed_direct", "booking", "airbnb", "imported_ical"].includes(
        item.status
      )
    );
    const blocked = active.filter((item) => item.status === "blocked");
    const pending = active.filter((item) =>
      ["pending_direct", "pending"].includes(item.status)
    );
    const paid = active.filter((item) =>
      ["deposit_paid", "paid"].includes(item.paymentStatus)
    );
    const welcomateToCheck = active.filter((item) =>
      ["to_send", "sent", "missing", undefined, null, ""].includes(
        item.welcomateStatus
      )
    );

    return {
      active: active.length,
      confirmed: confirmed.length,
      blocked: blocked.length,
      pending: pending.length,
      paid: paid.length,
      welcomateToCheck: welcomateToCheck.length,
    };
  }, [bookings]);


  const structureStats = useMemo(() => {
    const today = getToday();
    const confirmedStatuses = ["confirmed_direct", "booking", "airbnb", "imported_ical"];
    const preparationCheckKeys = ["cleaning", "bathroom", "kitchen", "linen", "keys", "finalCheck"];

    const pastLimitDate = parseDateAsUTC(today);
    pastLimitDate.setUTCDate(pastLimitDate.getUTCDate() - 30);
    const pastLimit = pastLimitDate.toISOString().slice(0, 10);

    const futureLimitDate = parseDateAsUTC(today);
    futureLimitDate.setUTCDate(futureLimitDate.getUTCDate() + 14);
    const futureLimit = futureLimitDate.toISOString().slice(0, 10);

    const unitNameById = new Map(units.map((unit) => [unit.id, unit.name]));

    const realRows = allBookings.filter(
      (booking) => booking.status !== "cancelled" && booking.status !== "blocked"
    );

    const activeRows = realRows.filter((booking) => {
      const checkOut = String(booking.checkOut || "");
      return !checkOut || checkOut > today;
    });

    const confirmedRows = activeRows.filter((booking) =>
      confirmedStatuses.includes(booking.status)
    );

    const allConfirmedRows = realRows.filter((booking) =>
      confirmedStatuses.includes(booking.status)
    );

    const getTotal = (booking) => Number(booking.totalPrice || 0);
    const getDeposit = (booking) => Number(booking.depositAmount || 0);
    const getCleaningCost = (booking) => Number(booking.cleaningCost || 0);

    const getPaidAmount = (booking) => {
      if (booking.paymentStatus === "paid") return getTotal(booking);
      if (booking.paymentStatus === "deposit_paid") return getDeposit(booking);
      return 0;
    };

    const revenue = allConfirmedRows.reduce((sum, booking) => sum + getTotal(booking), 0);
    const collected = realRows.reduce((sum, booking) => sum + getPaidAmount(booking), 0);
    const cleaningCostTotal = realRows.reduce(
      (sum, booking) => sum + getCleaningCost(booking),
      0
    );

    const cleaningRows = realRows
      .filter((booking) => confirmedStatuses.includes(booking.status))
      .filter((booking) => {
        const checkOut = String(booking.checkOut || "");

        if (!checkOut || checkOut < pastLimit || checkOut > futureLimit) {
          return false;
        }

        const status = booking.preparationStatus || "to_do";
        const checks = booking.preparationChecks || {};
        const completedChecks = preparationCheckKeys.filter((key) => Boolean(checks[key]));
        const ready = status === "completed" && completedChecks.length === preparationCheckKeys.length;

        return !ready;
      })
      .map((booking) => ({
        ...booking,
        unitName: unitNameById.get(booking.unitId || UNIT_ID) || booking.unitId || UNIT_ID,
      }))
      .sort((a, b) => String(a.checkOut || "").localeCompare(String(b.checkOut || "")));

    const unitRows = units
      .map((unit) => {
        const rows = realRows.filter((booking) => (booking.unitId || UNIT_ID) === unit.id);
        const active = rows.filter((booking) => {
          const checkOut = String(booking.checkOut || "");
          return !checkOut || checkOut > today;
        });
        const confirmed = active.filter((booking) => confirmedStatuses.includes(booking.status));
        const unitRevenue = rows
          .filter((booking) => confirmedStatuses.includes(booking.status))
          .reduce((sum, booking) => sum + getTotal(booking), 0);
        const unitCollected = rows.reduce((sum, booking) => sum + getPaidAmount(booking), 0);
        const unitCleaningCost = rows.reduce((sum, booking) => sum + getCleaningCost(booking), 0);
        const unitCleaningRows = cleaningRows.filter((booking) => (booking.unitId || UNIT_ID) === unit.id);

        return {
          id: unit.id,
          name: unit.name,
          active: active.length,
          confirmed: confirmed.length,
          revenue: unitRevenue,
          collected: unitCollected,
          cleaningCost: unitCleaningCost,
          netRevenue: unitRevenue - unitCleaningCost,
          cleaningTodo: unitCleaningRows.length,
        };
      })
      .filter(
        (unit) =>
          unit.active > 0 ||
          unit.confirmed > 0 ||
          unit.revenue > 0 ||
          unit.collected > 0 ||
          unit.cleaningCost > 0 ||
          unit.cleaningTodo > 0
      );

    return {
      active: activeRows.length,
      confirmed: confirmedRows.length,
      revenue,
      collected,
      cleaningCostTotal,
      netRevenue: revenue - cleaningCostTotal,
      cleaningTodo: cleaningRows.length,
      unitRows,
      cleaningRows,
    };
  }, [allBookings, units]);


  const [availabilityMonth, setAvailabilityMonth] = useState(() => getToday().slice(0, 7));
  const [availabilitySelectedDate, setAvailabilitySelectedDate] = useState(() => getToday());

  const [plannerLocks, setPlannerLocks] = useState({ month: "", ready: false, rows: [] });
  const [plannerFocus, setPlannerFocus] = useState("");
  useEffect(() => {
    if (!isAdmin || activeTab !== "availability") return undefined;
    const month = availabilityMonth || getToday().slice(0,7);
    const {start,end} = planningRange(month);
    setPlannerLocks({month,ready:false,rows:[]});
    return onSnapshot(query(collection(db,"nights"),where("date",">=",start),where("date","<",end)),
      {includeMetadataChanges:true},
      snap => setPlannerLocks({month,ready:!snap.metadata.fromCache && !snap.metadata.hasPendingWrites,
        rows:snap.docs.map(d=>({...d.data(),id:d.id}))}),
      () => setPlannerLocks({month,ready:false,rows:[]}));
  }, [isAdmin, activeTab, availabilityMonth]);
  useEffect(() => {
    if (activeTab === "calendar" && plannerFocus && selectedBooking?.id === plannerFocus) {
      scrollToBookingSection("planner-booking-detail");
      setPlannerFocus("");
    }
  }, [activeTab, plannerFocus, selectedBooking?.id]);

  function openPlanningBooking(booking, unit) {
    if (!booking?.id) return;
    setSelectedUnitId(booking.unitId || unit.id);
    setSelectedBookingId(booking.id);
    setPlannerFocus(booking.id);
    setActiveTab("calendar");
  }
  function preparePlanningAction(unit, date, kind) {
    if (unit.active === false || !calendarLoaded.units || !calendarLoaded.bookings ||
      !plannerBookingsVerified || plannerLocks.month !== availabilityMonth || !plannerLocks.ready ||
      date < planningRange(availabilityMonth).start || date >= planningRange(availabilityMonth).end ||
      planningCell({bookings:allBookings,locks:plannerLocks.rows,unitId:unit.id,date,defaultUnitId:UNIT_ID,ready:true}).kind !== "free") {
      setError("Disponibilità non verificata: aggiorna il calendario prima di procedere.");
      return;
    }
    const end = nextCalendarDay(date);
    setSelectedUnitId(unit.id);
    setSelectedBookingId("");
    if (kind === "new") setNewBooking({guestName:"",guestEmail:"",guestPhone:"",checkIn:date,checkOut:end,guests:1,source:"manual",status:"confirmed_direct",totalPrice:"",depositAmount:"",paymentStatus:"unpaid",welcomateStatus:"to_send",notes:""});
    else setBlockForm({checkIn:date,checkOut:end,notes:""});
    setActiveTab(kind);
    setMessage("Alloggio e date precompilati. Controlla il periodo e salva per confermare.");
  }

  const availabilityCalendar = useMemo(() => {
    const month = availabilityMonth || getToday().slice(0, 7);
    const selectedDate =
      availabilitySelectedDate && availabilitySelectedDate.startsWith(month)
        ? availabilitySelectedDate
        : month + "-01";

    const visibleUnits = calendarLoaded.units && calendarLoaded.bookings
      ? units.map((unit) => ({
        ...unit,
        displayName: unit.publicName || unit.name || unit.id,
      }))
      : [];

    const range = planningRange(month);
    const ready = plannerBookingsVerified && plannerLocks.month === month && plannerLocks.ready;
    const days = [];
    for (let date=range.start; date<range.end; date=nextCalendarDay(date)) {
      days.push({date,label:formatDate(date).slice(0,5),inMonth:date.startsWith(month),isToday:date===getToday(),isSelected:date===selectedDate});
    }
    const inspect = (unit,date) => planningCell({bookings:allBookings,locks:plannerLocks.rows,unitId:unit.id,date,defaultUnitId:UNIT_ID,ready});
    const makeCell = (unit,date) => {
      const result = inspect(unit,date);
      const status = result.kind === "unknown" ? {label:"Da verificare",shortLabel:"N/D",className:"border-slate-300 bg-slate-50 text-slate-700",priority:5} :
        result.kind === "conflict" ? {label:"Anomalia",shortLabel:"Verifica",className:"border-orange-400 bg-orange-50 text-orange-900",priority:6} :
        getCellStatus(result.booking);
      return {unit,...result,...status};
    };

    const getCellStatus = (booking) => {
      if (!booking) {
        return {
          label: "Libero",
          shortLabel: "Libero",
          className: "border-green-200 bg-green-50 text-green-900",
          priority: 0,
        };
      }

      const status = String(booking.status || "");

      if (status === "blocked") {
        return {
          label: "Blocco",
          shortLabel: "Blocco",
          className: "border-slate-300 bg-slate-100 text-slate-900",
          priority: 3,
        };
      }

      if (["pending_direct","pending","pending_payment"].includes(status)) {
        return {
          label: "Richiesta",
          shortLabel: "Rich.",
          className: "border-amber-300 bg-amber-50 text-amber-900",
          priority: 2,
        };
      }

      return {
        label: "Occupato",
        shortLabel: "Occ.",
        className: "border-red-200 bg-red-50 text-red-900",
        priority: 4,
      };
    };

    const rows = days.map((day) => {
      const cells = visibleUnits.map(unit => makeCell(unit,day.date));

      return {
        ...day,
        cells,
        occupiedCount: cells.filter(cell => cell.kind === "booking" && cell.priority === 4).length,
        blockedCount: cells.filter(cell => cell.kind === "booking" && cell.priority === 3).length,
        requestCount: cells.filter(cell => cell.kind === "booking" && cell.priority === 2).length,
        freeCount: cells.filter(cell => cell.kind === "free").length,
      };
    });

    const selectedRows = visibleUnits.map((unit) => {
      const cell = makeCell(unit,selectedDate);
      const booking = cell.booking;
      const totalPrice = Number(booking?.totalPrice || 0);
      const depositAmount = Number(booking?.depositAmount || 0);
      const paidAmount =
        booking?.paymentStatus === "paid"
          ? totalPrice
          : booking?.paymentStatus === "deposit_paid"
            ? depositAmount
            : 0;

      return {
        ...cell,
        totalPrice,
        depositAmount,
        paidAmount,
        balanceDue: Math.max(totalPrice - paidAmount, 0),
      };
    });

    const monthRows = rows.filter((row) => row.inMonth);
    // Le bozze sono mostrate, ma escluse dalle disponibilità vendibili.
    const activeCells = monthRows.flatMap((row) => row.cells.filter((cell) => cell.unit.active !== false));
    const totalSlots = activeCells.length;
    const occupiedSlots = activeCells.filter(cell => cell.kind === "booking" && cell.priority === 4).length;
    const blockedSlots = activeCells.filter(cell => cell.kind === "booking" && cell.priority === 3).length;
    const requestSlots = activeCells.filter(cell => cell.kind === "booking" && cell.priority === 2).length;
    const freeSlots = activeCells.filter(cell => cell.kind === "free").length;
    const reviewSlots = activeCells.filter(cell => ["unknown","conflict"].includes(cell.kind)).length;

    return {
      month,
      selectedDate,
      units: visibleUnits,
      rows,
      selectedRows,
      stats: {
        totalSlots,
        freeSlots,
        occupiedSlots,
        blockedSlots,
        requestSlots, reviewSlots, ready,
      },
    };
  }, [allBookings, availabilityMonth, availabilitySelectedDate, units, calendarLoaded, plannerLocks, plannerBookingsVerified]);

  const economyStats = useMemo(() => {
    const today = getToday();
    const currentMonth = today.slice(0, 7);
    const currentYear = today.slice(0, 4);

    const isInsideSelectedPeriod = (booking) => {
      const checkIn = String(booking.checkIn || "");

      if (economyPeriod === "all") return true;
      if (!checkIn) return false;

      if (economyPeriod === "today") {
        return checkIn === today;
      }

      if (economyPeriod === "month") {
        return checkIn.slice(0, 7) === currentMonth;
      }

      if (economyPeriod === "year") {
        return checkIn.slice(0, 4) === currentYear;
      }

      if (economyPeriod === "custom") {
        if (economyDateFrom && checkIn < economyDateFrom) return false;
        if (economyDateTo && checkIn > economyDateTo) return false;
        return true;
      }

      return true;
    };

    const activeRows = bookings
      .filter((booking) => booking.status !== "cancelled")
      .filter(isInsideSelectedPeriod);

    const realBookings = activeRows.filter((booking) => booking.status !== "blocked");

    const confirmedRows = realBookings.filter((booking) =>
      ["confirmed_direct", "booking", "airbnb", "imported_ical"].includes(booking.status)
    );

    const getTotal = (booking) => Number(booking.totalPrice || 0);
    const getDeposit = (booking) => Number(booking.depositAmount || 0);

    const getPaidAmount = (booking) => {
      if (booking.paymentStatus === "paid") return getTotal(booking);
      if (booking.paymentStatus === "deposit_paid") return getDeposit(booking);
      return 0;
    };

    const confirmedRevenue = confirmedRows.reduce(
      (sum, booking) => sum + getTotal(booking),
      0
    );

    const collected = realBookings.reduce(
      (sum, booking) => sum + getPaidAmount(booking),
      0
    );

    const depositCollected = realBookings.reduce((sum, booking) => {
      if (booking.paymentStatus === "deposit_paid") return sum + getDeposit(booking);
      return sum;
    }, 0);

    const balanceDue = realBookings.reduce((sum, booking) => {
      const due = Math.max(getTotal(booking) - getPaidAmount(booking), 0);
      return sum + due;
    }, 0);

    const soldNights = confirmedRows.reduce(
      (sum, booking) => sum + getNightsCount(booking.checkIn, booking.checkOut),
      0
    );

    const averageNight = soldNights > 0 ? confirmedRevenue / soldNights : 0;

    const reportRows = realBookings
      .map((booking) => {
        const total = getTotal(booking);
        const paid = getPaidAmount(booking);
        const due = Math.max(total - paid, 0);

        return {
          ...booking,
          nights: getNightsCount(booking.checkIn, booking.checkOut),
          paidAmount: paid,
          balanceDue: due,
        };
      })
      .sort((a, b) => String(a.checkIn || "").localeCompare(String(b.checkIn || "")));

    const urgentLimitDate = parseDateAsUTC(today);
    urgentLimitDate.setUTCDate(urgentLimitDate.getUTCDate() + 7);
    const urgentLimit = urgentLimitDate.toISOString().slice(0, 10);

    const pendingPayments = realBookings
      .map((booking) => {
        const total = getTotal(booking);
        const paid = getPaidAmount(booking);
        const due = Math.max(total - paid, 0);
        const checkIn = String(booking.checkIn || "");
        const isUrgentBalance = due > 0 && checkIn >= today && checkIn <= urgentLimit;

        return {
          ...booking,
          nights: getNightsCount(booking.checkIn, booking.checkOut),
          paidAmount: paid,
          balanceDue: due,
          isUrgentBalance,
        };
      })
      .filter((booking) => booking.balanceDue > 0)
      .sort((a, b) => {
        if (a.isUrgentBalance !== b.isUrgentBalance) {
          return a.isUrgentBalance ? -1 : 1;
        }

        return String(a.checkIn || "").localeCompare(String(b.checkIn || ""));
      });

    const urgentBalanceRows = pendingPayments.filter((booking) => booking.isUrgentBalance);

    return {
      confirmedRevenue,
      collected,
      depositCollected,
      balanceDue,
      soldNights,
      averageNight,
      pendingPayments,
      reportRows,
      openBalanceCount: pendingPayments.length,
      urgentBalanceCount: urgentBalanceRows.length,
      urgentBalanceTotal: urgentBalanceRows.reduce((sum, booking) => sum + Number(booking.balanceDue || 0), 0),
      filteredCount: realBookings.length,
    };
  }, [bookings, economyPeriod, economyDateFrom, economyDateTo]);

  const reconciledEconomy = useMemo(() => {
    const today = getToday();
    const rows = allBookings.filter(b => selectedUnitId === "__all_units__" || (b.unitId || UNIT_ID) === selectedUnitId)
      .filter(b => !["blocked","available","deleted"].includes(String(b.status || "").toLowerCase()))
      .filter(b => {
        const date = String(b.checkIn || "");
        if (economyPeriod === "all") return true;
        if (!date) return false;
        if (economyPeriod === "today") return date === today;
        if (economyPeriod === "month") return date.slice(0,7) === today.slice(0,7);
        if (economyPeriod === "year") return date.slice(0,4) === today.slice(0,4);
        return (!economyDateFrom || date >= economyDateFrom) && (!economyDateTo || date <= economyDateTo);
      }).map(booking => ({ booking, ...calculateBookingEconomy(booking) }));
    const byUnit = new Map();
    for (const row of rows) {
      const key = row.booking.unitId || UNIT_ID;
      if (!byUnit.has(key)) byUnit.set(key, []);
      byUnit.get(key).push(row);
    }
    return { rows, totals: summarizeEconomy(rows), units: Array.from(byUnit, ([id, group]) => ({
      id, name: units.find(u => u.id === id)?.name || id, ...summarizeEconomy(group)
    })) };
  }, [allBookings, units, selectedUnitId, economyPeriod, economyDateFrom, economyDateTo]);

  function getBookingReadiness(booking) {
    if (!booking) {
      return {
        ready: false,
        label: "Da completare",
        severity: "high",
        issues: ["Prenotazione non selezionata"],
      };
    }

    if (booking.status === "blocked" || booking.status === "cancelled") {
      return {
        ready: false,
        label: "Non operativa",
        severity: "low",
        issues: [],
      };
    }

    const issues = [];
    const total = Number(booking.totalPrice || 0);
    const deposit = Number(booking.depositAmount || 0);
    const paymentStatus = String(booking.paymentStatus || "unpaid");
    const source = String(booking.source || "");
    const status = String(booking.status || "");

    const paidAmount =
      paymentStatus === "paid"
        ? total
        : paymentStatus === "deposit_paid"
          ? deposit
          : 0;

    const balanceDue = Math.max(total - paidAmount, 0);

    if (total <= 0) {
      issues.push("Prezzo totale mancante");
    }

    if (!String(booking.guestPhone || "").trim()) {
      issues.push("Telefono ospite mancante");
    }

    if (!String(booking.guestEmail || "").trim()) {
      issues.push("Email ospite mancante");
    }

    if (paymentStatus === "unpaid" || paymentStatus === "failed" || paymentStatus === "expired") {
      issues.push("Pagamento non completato");
    }

    if (paymentStatus === "pending") {
      issues.push("Link creato / in attesa pagamento da controllare");
    }

    if (paymentStatus === "deposit_paid" && balanceDue > 0) {
      issues.push("Saldo ancora da incassare");
    }

    if (!["sent", "completed", "not_needed"].includes(String(booking.welcomateStatus || ""))) {
      issues.push("WelcoMate da inviare o controllare");
    }

    if (
      (source === "direct_site" || ["pending_direct", "confirmed_direct"].includes(status)) &&
      !(booking.privacyAccepted && booking.termsAccepted)
    ) {
      issues.push("Consenso privacy/termini non registrato");
    }

    const highProblems = issues.filter((issue) =>
      issue.includes("Prezzo") ||
      issue.includes("Telefono") ||
      issue.includes("Pagamento non completato") ||
      issue.includes("in corso")
    );

    if (issues.length === 0) {
      return {
        ready: true,
        label: "Pronta",
        severity: "ok",
        issues: [],
      };
    }

    return {
      ready: false,
      label: highProblems.length > 0 ? "Da completare" : "Da controllare",
      severity: highProblems.length > 0 ? "high" : "medium",
      issues,
    };
  }

  function getReadinessClass(readiness) {
    if (readiness?.ready) {
      return "border-green-200 bg-green-50 text-green-900";
    }

    if (readiness?.severity === "high") {
      return "border-red-200 bg-red-50 text-red-900";
    }

    if (readiness?.severity === "low") {
      return "border-slate-200 bg-slate-100 text-slate-900";
    }

    return "border-amber-200 bg-amber-50 text-amber-900";
  }

  const qualityStats = useMemo(() => {
    const rows = bookings
      .filter((booking) => booking.status !== "blocked" && booking.status !== "cancelled")
      .map((booking) => ({
        ...booking,
        readiness: getBookingReadiness(booking),
      }))
      .sort((a, b) => String(a.checkIn || "").localeCompare(String(b.checkIn || "")));

    const readyRows = rows.filter((booking) => booking.readiness.ready);
    const toCompleteRows = rows.filter((booking) => booking.readiness.severity === "high");
    const toCheckRows = rows.filter((booking) => booking.readiness.severity === "medium");

    const missingPriceRows = rows.filter((booking) =>
      booking.readiness.issues.some((issue) => issue.includes("Prezzo"))
    );

    const missingContactRows = rows.filter((booking) =>
      booking.readiness.issues.some((issue) => issue.includes("Telefono") || issue.includes("Email"))
    );

    const paymentProblemRows = rows.filter((booking) =>
      booking.readiness.issues.some((issue) => issue.includes("Pagamento") || issue.includes("Saldo"))
    );

    const welcomateProblemRows = rows.filter((booking) =>
      booking.readiness.issues.some((issue) => issue.includes("WelcoMate"))
    );

    return {
      rows,
      readyRows,
      toCompleteRows,
      toCheckRows,
      missingPriceRows,
      missingContactRows,
      paymentProblemRows,
      welcomateProblemRows,
    };
  }, [bookings]);

  const checkinStats = useMemo(() => {
    const today = getToday();
    const limitDate = parseDateAsUTC(today);
    limitDate.setUTCDate(limitDate.getUTCDate() + 7);
    const limit = limitDate.toISOString().slice(0, 10);

    const activeStatuses = ["confirmed_direct", "booking", "airbnb", "imported_ical"];

    const rows = bookings
      .filter((booking) => booking.status !== "cancelled" && booking.status !== "blocked")
      .filter((booking) => activeStatuses.includes(booking.status))
      .filter((booking) => {
        const checkIn = String(booking.checkIn || "");
        return checkIn >= today && checkIn <= limit;
      })
      .map((booking) => {
        const readiness = getBookingReadiness(booking);
        const total = Number(booking.totalPrice || 0);
        const deposit = Number(booking.depositAmount || 0);
        const paymentStatus = String(booking.paymentStatus || "unpaid");
        const paidAmount =
          paymentStatus === "paid"
            ? total
            : paymentStatus === "deposit_paid"
              ? deposit
              : 0;
        const balanceDue = Math.max(total - paidAmount, 0);
        const checkIn = String(booking.checkIn || "");
        const isToday = checkIn === today;
        const welcomateOpen = !["sent", "completed", "not_needed"].includes(
          String(booking.welcomateStatus || "")
        );

        return {
          ...booking,
          readiness,
          balanceDue,
          isToday,
          welcomateOpen,
        };
      })
      .sort((a, b) => String(a.checkIn || "").localeCompare(String(b.checkIn || "")));

    return {
      rows,
      todayRows: rows.filter((booking) => booking.isToday),
      readyRows: rows.filter((booking) => booking.readiness.ready),
      notReadyRows: rows.filter((booking) => !booking.readiness.ready),
      openBalanceRows: rows.filter((booking) => booking.balanceDue > 0),
      welcomateRows: rows.filter((booking) => booking.welcomateOpen),
    };
  }, [bookings]);

  function getPreparationLabel(status) {
    if (status === "completed") return "Completata";
    if (status === "in_progress") return "In corso";
    return "Da fare";
  }

  function getPreparationClass(status) {
    if (status === "completed") return "border-green-200 bg-green-50 text-green-900";
    if (status === "in_progress") return "border-amber-200 bg-amber-50 text-amber-900";
    return "border-red-200 bg-red-50 text-red-900";
  }

  const preparationStats = useMemo(() => {
    const today = getToday();
    const limitDate = parseDateAsUTC(today);
    limitDate.setUTCDate(limitDate.getUTCDate() + 14);
    const limit = limitDate.toISOString().slice(0, 10);

    const pastLimitDate = parseDateAsUTC(today);
    pastLimitDate.setUTCDate(pastLimitDate.getUTCDate() - 30);
    const pastLimit = pastLimitDate.toISOString().slice(0, 10);

    const activeStatuses = ["confirmed_direct", "booking", "airbnb", "imported_ical"];

    const activeRows = bookings
      .filter((booking) => booking.status !== "cancelled" && booking.status !== "blocked")
      .filter((booking) => activeStatuses.includes(booking.status))
      .sort((a, b) => String(a.checkIn || "").localeCompare(String(b.checkIn || "")));

    const preparationCheckKeys = ["cleaning", "bathroom", "kitchen", "linen", "keys", "finalCheck"];

    const rows = activeRows
      .filter((booking) => {
        const checkOut = String(booking.checkOut || "");

        if (!checkOut || checkOut < pastLimit || checkOut > limit) {
          return false;
        }

        const status = booking.preparationStatus || "to_do";
        const checks = booking.preparationChecks || {};
        const completedChecks = preparationCheckKeys.filter((key) => Boolean(checks[key]));
        const ready = status === "completed" && completedChecks.length === preparationCheckKeys.length;

        return !ready;
      })
      .map((booking) => {
        const rawNextBooking =
          activeRows.find(
            (item) =>
              item.id !== booking.id &&
              String(item.checkIn || "") >= String(booking.checkOut || "")
          ) || null;

        const nextArrivalGapDays =
          rawNextBooking && booking.checkOut && rawNextBooking.checkIn
            ? Math.round(
                (parseDateAsUTC(rawNextBooking.checkIn).getTime() -
                  parseDateAsUTC(booking.checkOut).getTime()) /
                  (24 * 60 * 60 * 1000)
              )
            : null;

        const nextBooking =
          nextArrivalGapDays !== null && nextArrivalGapDays >= 0 && nextArrivalGapDays <= 7
            ? rawNextBooking
            : null;

        const status = booking.preparationStatus || "to_do";
        const checks = booking.preparationChecks || {};
        const checkKeys = preparationCheckKeys;
        const completedChecks = checkKeys.filter((key) => Boolean(checks[key]));

        return {
          ...booking,
          preparationStatus: status,
          preparationChecks: checks,
          preparationCompletedChecks: completedChecks.length,
          preparationTotalChecks: checkKeys.length,
          preparationReady: status === "completed" && completedChecks.length === checkKeys.length,
          nextBooking,
          nextArrivalGapDays,
          hasFarNextBooking: Boolean(rawNextBooking && !nextBooking),
          isTodayCheckout: String(booking.checkOut || "") === today,
          isSameDayTurnover: nextBooking?.checkIn === booking.checkOut,
        };
      })
      .sort((a, b) => {
        if (a.isTodayCheckout !== b.isTodayCheckout) return a.isTodayCheckout ? -1 : 1;
        if (a.isSameDayTurnover !== b.isSameDayTurnover) return a.isSameDayTurnover ? -1 : 1;
        return String(a.checkOut || "").localeCompare(String(b.checkOut || ""));
      });

    return {
      rows,
      todayRows: rows.filter((booking) => booking.isTodayCheckout),
      sameDayRows: rows.filter((booking) => booking.isSameDayTurnover),
      toDoRows: rows.filter((booking) => booking.preparationStatus === "to_do"),
      inProgressRows: rows.filter((booking) => booking.preparationStatus === "in_progress"),
      completedRows: rows.filter((booking) => booking.preparationStatus === "completed"),
      notReadyRows: rows.filter((booking) => !booking.preparationReady),
    };
  }, [bookings]);

  const controlsStats = useMemo(() => {
    const today = getToday();
    const urgentLimitDate = parseDateAsUTC(today);
    urgentLimitDate.setUTCDate(urgentLimitDate.getUTCDate() + 7);
    const urgentLimit = urgentLimitDate.toISOString().slice(0, 10);

    const activeRows = bookings.filter((booking) => booking.status !== "cancelled");
    const realRows = activeRows.filter((booking) => booking.status !== "blocked");
    const confirmedStatuses = ["confirmed_direct", "booking", "airbnb", "imported_ical"];

    const getTotal = (booking) => Number(booking.totalPrice || 0);
    const getDeposit = (booking) => Number(booking.depositAmount || 0);

    const getPaidAmount = (booking) => {
      if (booking.paymentStatus === "paid") return getTotal(booking);
      if (booking.paymentStatus === "deposit_paid") return getDeposit(booking);
      return 0;
    };

    const rowsWithControlData = realRows.map((booking) => {
      const total = getTotal(booking);
      const paid = getPaidAmount(booking);
      const balanceDue = Math.max(total - paid, 0);
      const checkIn = String(booking.checkIn || "");
      const isCheckInSoon = checkIn >= today && checkIn <= urgentLimit;
      const missingPhone = !String(booking.guestPhone || "").trim();
      const missingEmail = !String(booking.guestEmail || "").trim();
      const missingContact = missingPhone || missingEmail;
      const missingPrice = total <= 0;
      const welcomateStatus = booking.welcomateStatus || "to_send";
      const welcomateNeedsWork = ["to_send", "missing", "", undefined, null].includes(welcomateStatus);
      const isConfirmed = confirmedStatuses.includes(booking.status);

      return {
        ...booking,
        total,
        paidAmount: paid,
        balanceDue,
        isCheckInSoon,
        missingPhone,
        missingEmail,
        missingContact,
        missingPrice,
        welcomateNeedsWork,
        isConfirmed,
      };
    });

    const requestsToConfirm = rowsWithControlData.filter((booking) =>
      ["pending_direct", "pending"].includes(booking.status)
    );

    const openBalances = rowsWithControlData.filter((booking) => booking.balanceDue > 0);

    const welcomateToSend = rowsWithControlData.filter(
      (booking) => booking.isConfirmed && booking.welcomateNeedsWork
    );

    const checkInsSoon = rowsWithControlData.filter(
      (booking) => booking.isConfirmed && booking.isCheckInSoon
    );

    const missingPriceRows = rowsWithControlData.filter((booking) => booking.missingPrice);
    const missingContactRows = rowsWithControlData.filter((booking) => booking.missingContact);

    const actionRows = [];

    requestsToConfirm.forEach((booking) => {
      actionRows.push({
        id: booking.id + "_confirm",
        booking,
        priority: "Alta",
        type: "Richiesta da confermare",
        detail: "Richiesta non ancora confermata",
        action: "confirm",
      });
    });

    openBalances.forEach((booking) => {
      actionRows.push({
        id: booking.id + "_balance",
        booking,
        priority: booking.isCheckInSoon ? "Alta" : "Media",
        type: "Saldo da incassare",
        detail: "Da ricevere " + formatEuro(booking.balanceDue),
        action: "balance",
      });
    });

    welcomateToSend.forEach((booking) => {
      actionRows.push({
        id: booking.id + "_welcomate",
        booking,
        priority: booking.isCheckInSoon ? "Alta" : "Media",
        type: "WelcoMate da gestire",
        detail: getWelcomateLabel(booking.welcomateStatus),
        action: "welcomate",
      });
    });

    missingPriceRows.forEach((booking) => {
      actionRows.push({
        id: booking.id + "_price",
        booking,
        priority: "Media",
        type: "Prezzo mancante",
        detail: "Totale prenotazione non inserito",
        action: "details",
      });
    });

    missingContactRows.forEach((booking) => {
      actionRows.push({
        id: booking.id + "_contact",
        booking,
        priority: booking.isCheckInSoon ? "Alta" : "Media",
        type: "Contatto incompleto",
        detail:
          (booking.missingPhone ? "telefono mancante" : "") +
          (booking.missingPhone && booking.missingEmail ? " · " : "") +
          (booking.missingEmail ? "email mancante" : ""),
        action: "details",
      });
    });

    actionRows.sort((a, b) => {
      const priorityOrder = { Alta: 0, Media: 1, Bassa: 2 };
      const priorityDiff = (priorityOrder[a.priority] ?? 9) - (priorityOrder[b.priority] ?? 9);
      if (priorityDiff !== 0) return priorityDiff;
      return String(a.booking.checkIn || "").localeCompare(String(b.booking.checkIn || ""));
    });

    return {
      requestsToConfirm,
      openBalances,
      welcomateToSend,
      checkInsSoon,
      missingPriceRows,
      missingContactRows,
      actionRows: actionRows.slice(0, 40),
      urgentActionRows: actionRows.filter((item) => item.priority === "Alta").slice(0, 40),
      futureActionRows: actionRows.filter((item) => item.priority !== "Alta").slice(0, 40),
      openBalanceTotal: openBalances.reduce((sum, booking) => sum + Number(booking.balanceDue || 0), 0),
    };
  }, [bookings]);

  const backupStats = useMemo(() => {
    const today = getToday();
    const allRows = bookings;
    const futureRows = bookings.filter((booking) => {
      if (booking.status === "cancelled") return false;
      return String(booking.checkOut || booking.checkIn || "") >= today;
    });
    const cancelledRows = bookings.filter((booking) => booking.status === "cancelled");
    const deletedOrCancelledLogs = visibleActivityLogs.filter((log) =>
      ["deleted_booking", "cancelled_booking"].includes(log.action)
    );

    return {
      allBookings: allRows.length,
      futureBookings: futureRows.length,
      cancelledBookings: cancelledRows.length,
      activityLogs: visibleActivityLogs.length,
      deletedOrCancelledLogs: deletedOrCancelledLogs.length,
    };
  }, [bookings, visibleActivityLogs]);

  function clearMessages() {
    setMessage("");
    setError("");
    setSettingsSavedAt("");
    setSyncResult(null);
    setCleanupResult(null);
    setManualCopy({ title: "", text: "" });
  }

  async function reconcileBookingEconomy(booking) {
    if (reconciliationBusy || !booking?.id) return;
    clearMessages();
    const existing = booking.economyReconciliation || {};
    const fields = [
      ["received", "Incassi LORDI complessivi effettivamente ricevuti per questa prenotazione, inclusi tutti i canali e le caparre. NON aggiungere la caparra due volte.", "receivedCents"],
      ["refunded", "Rimborsi effettivamente eseguiti (totale cumulativo).", "refundedCents"],
      ["commission", "Commissioni effettive Booking, Airbnb e Stripe (totale cumulativo).", "commissionCents"],
      ["maintenance", "Spese di manutenzione attribuite alla prenotazione.", "maintenanceCents"],
      ["other", "Altre spese attribuite alla prenotazione, ESCLUSE pulizie e commissioni.", "otherCents"],
    ];
    const input = {};
    for (const [key,label,stored] of fields) {
      const value = window.prompt(label + "\nInserisci 0 solo se confermi che non ci sono importi.", Number.isSafeInteger(existing[stored]) ? (existing[stored]/100).toFixed(2).replace(".",",") : "");
      if (value === null) return;
      input[key] = value;
    }
    const reference = window.prompt("Riferimento contabile: estratto conto, ricevute o rendiconto del portale (senza dati di carte).", existing.reference || "");
    if (reference === null) return;
    input.reference = reference;
    try {
      const reconciliation = buildReconciliation(booking, input);
      if (!window.confirm("Confermi questi totali cumulativi verificati? Non modificano lo stato del pagamento, non eseguono rimborsi e non cambiano le disponibilità.")) return;
      setReconciliationBusy(true);
      const ref = doc(db, "bookings", booking.id);
      await runTransaction(db, async tx => {
        const snapshot = await tx.get(ref);
        if (!snapshot.exists()) throw new Error("Prenotazione non trovata.");
        const current = snapshot.data();
        if (reconciliationFingerprint(current) !== reconciliationFingerprint(booking) ||
            JSON.stringify(current.economyReconciliation || null) !== JSON.stringify(booking.economyReconciliation || null)) {
          throw new Error("Dati modificati nel frattempo: riapri la prenotazione e riconcilia nuovamente.");
        }
        tx.update(ref, { economyReconciliation: { ...reconciliation, updatedAt: serverTimestamp(), updatedBy: user?.email || "" } });
        const auditRef = doc(collection(db, "maintenanceLogs"));
        tx.set(auditRef, { type: "admin_activity", action: "economy_reconciled", bookingId: booking.id,
          unitId: current.unitId || UNIT_ID, previous: current.economyReconciliation || null,
          details: reconciliation, adminEmail: user?.email || "", createdAt: serverTimestamp() });
      });
      setMessage("Riconciliazione economica salvata. Nessun pagamento è stato eseguito.");
    } catch (error) {
      setError(error?.message || "Riconciliazione non salvata.");
    } finally { setReconciliationBusy(false); }
  }

  function exportEconomyCsv() {
    clearMessages();

    const rows = economyStats.reportRows || [];
    const today = getToday();
    const urgentLimitDate = parseDateAsUTC(today);
    urgentLimitDate.setUTCDate(urgentLimitDate.getUTCDate() + 7);
    const urgentLimit = urgentLimitDate.toISOString().slice(0, 10);

    if (rows.length === 0) {
      setError("Nessuna prenotazione da esportare nel periodo selezionato.");
      return;
    }

    const escapeCsv = (value) => {
      const textValue = String(value ?? "");
      return '"' + textValue.replaceAll('"', '""') + '"';
    };

    const moneyForCsv = (value) => {
      const number = Number(value || 0);
      return Number.isFinite(number) ? number.toFixed(2).replace(".", ",") : "0,00";
    };

    const headers = [
      "Unita",
      "Ospite",
      "Email",
      "Telefono",
      "Arrivo",
      "Partenza",
      "Notti",
      "Origine",
      "Stato",
      "Pagamento",
      "Totale",
      "Incassato stimato da stato",
      "Da ricevere stimato da stato",
      "Da incassare urgente",
      "Pagamento manuale da",
      "Pagamento manuale aggiornato il",
      "Note",
    ];

    const csvRows = [
      headers.map(escapeCsv).join(";"),
      ...rows.map((booking) =>
        [
          bookingUnitLabel(booking),
          booking.guestName || "",
          booking.guestEmail || "",
          booking.guestPhone || "",
          formatDate(booking.checkIn),
          formatDate(booking.checkOut),
          booking.nights || 0,
          getSourceLabel(booking.source),
          getStatusLabel(booking.status),
          getPaymentLabel(booking.paymentStatus),
          moneyForCsv(booking.totalPrice),
          moneyForCsv(booking.paidAmount),
          moneyForCsv(booking.balanceDue),
          booking.balanceDue > 0 &&
          String(booking.checkIn || "") >= today &&
          String(booking.checkIn || "") <= urgentLimit
            ? "Si"
            : "No",
          booking.manualPaymentUpdatedBy || "",
          formatDateTime(booking.manualPaymentUpdatedAt),
          booking.internalNotes || booking.notes || "",
        ]
          .map(escapeCsv)
          .join(";")
      ),
    ];

    const csv = "\uFEFF" + csvRows.join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);

    const periodLabel =
      economyPeriod === "custom"
        ? (economyDateFrom || "inizio") + "_" + (economyDateTo || "fine")
        : economyPeriod;

    const filename =
      "gelone-economia-" + selectedUnitId + "-" + periodLabel + "-" + getToday() + ".csv";

    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setMessage("Report economia esportato: " + rows.length + " prenotazioni.");

    addActivityLog("exported_economy_csv", null, {
      rows: rows.length,
      period: economyPeriod,
      dateFrom: economyDateFrom || "",
      dateTo: economyDateTo || "",
    });
  }

  function escapeCsvValue(value) {
    const textValue = String(value ?? "");
    return '"' + textValue.replaceAll('"', '""') + '"';
  }

  function moneyCsvValue(value) {
    const number = Number(value || 0);
    return Number.isFinite(number) ? number.toFixed(2).replace(".", ",") : "0,00";
  }

  function downloadCsvFile(filename, headers, rows) {
    if (!rows.length) {
      setError("Nessun dato da esportare per questa selezione.");
      return false;
    }

    const csvRows = [
      headers.map(escapeCsvValue).join(";"),
      ...rows.map((row) => row.map(escapeCsvValue).join(";")),
    ];

    const csv = "\uFEFF" + csvRows.join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    return true;
  }

  function exportBookingsCsv(mode = "all") {
    clearMessages();

    const today = getToday();

    let rows = bookings;

    if (mode === "future") {
      rows = bookings.filter((booking) => {
        if (booking.status === "cancelled") return false;
        return String(booking.checkOut || booking.checkIn || "") >= today;
      });
    }

    if (mode === "cancelled") {
      rows = bookings.filter((booking) => booking.status === "cancelled");
    }

    rows = [...rows].sort((a, b) =>
      String(a.checkIn || "").localeCompare(String(b.checkIn || ""))
    );

    const headers = [
      "Unita",
      "ID prenotazione",
      "Ospite",
      "Email",
      "Telefono",
      "Arrivo",
      "Partenza",
      "Notti",
      "Ospiti",
      "Origine",
      "Stato",
      "Pagamento",
      "Totale",
      "Caparra",
      "WelcoMate",
      "Creata",
      "Aggiornata",
      "Motivo cancellazione",
      "Note ospite",
      "Note interne",
    ];

    const csvRows = rows.map((booking) => [
      selectedUnit?.name || selectedUnitId,
      booking.id || "",
      booking.guestName || "",
      booking.guestEmail || "",
      booking.guestPhone || "",
      formatDate(booking.checkIn),
      formatDate(booking.checkOut),
      getNightsCount(booking.checkIn, booking.checkOut),
      booking.guests ?? "",
      getSourceLabel(booking.source),
      getStatusLabel(booking.status),
      getPaymentLabel(booking.paymentStatus),
      moneyCsvValue(booking.totalPrice),
      moneyCsvValue(booking.depositAmount),
      getWelcomateLabel(booking.welcomateStatus),
      formatDateTime(booking.createdAt),
      formatDateTime(booking.updatedAt),
      booking.cancellationReason || "",
      booking.notes || "",
      booking.internalNotes || "",
    ]);

    const filename =
      "gelone-prenotazioni-" + selectedUnitId + "-" + mode + "-" + today + ".csv";

    const ok = downloadCsvFile(filename, headers, csvRows);

    if (ok) {
      setMessage("Export prenotazioni creato: " + rows.length + " righe.");
      addActivityLog("exported_bookings_csv", null, {
        mode,
        rows: rows.length,
      });
    }
  }

  function exportActivityLogsCsv(mode = "all") {
    clearMessages();

    let rows = visibleActivityLogs;

    if (mode === "deleted_cancelled") {
      rows = visibleActivityLogs.filter((log) =>
        ["deleted_booking", "cancelled_booking"].includes(log.action)
      );
    }

    const headers = [
      "Data",
      "Admin",
      "Azione",
      "Unita",
      "Booking ID",
      "Ospite",
      "Email",
      "Telefono",
      "Arrivo",
      "Partenza",
      "Stato",
      "Pagamento",
      "Dettagli",
    ];

    const csvRows = rows.map((log) => [
      formatDateTime(log.createdAt),
      log.adminEmail || "",
      String(log.action || "").replaceAll("_", " "),
      log.unitName || log.unitId || "",
      log.bookingId || "",
      log.guestName || "",
      log.guestEmail || "",
      log.guestPhone || "",
      formatDate(log.checkIn),
      formatDate(log.checkOut),
      log.status || "",
      getPaymentLabel(log.paymentStatus),
      log.details ? JSON.stringify(log.details) : "",
    ]);

    const filename =
      "gelone-log-attivita-" + selectedUnitId + "-" + mode + "-" + getToday() + ".csv";

    const ok = downloadCsvFile(filename, headers, csvRows);

    if (ok) {
      setMessage("Export log attività creato: " + rows.length + " righe.");
      addActivityLog("exported_activity_logs_csv", null, {
        mode,
        rows: rows.length,
      });
    }
  }


  function normalizeBackupValue(value) {
    if (value === null || value === undefined) return value;

    if (typeof value?.toDate === "function") {
      try {
        return value.toDate().toISOString();
      } catch {
        return String(value);
      }
    }

    if (Array.isArray(value)) {
      return value.map((item) => normalizeBackupValue(item));
    }

    if (typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, normalizeBackupValue(entry)])
      );
    }

    return value;
  }

  function exportFullBackupJson() {
    clearMessages();

    const payload = {
      backupType: "gelone_pms_admin_export",
      backupVersion: 1,
      generatedAt: new Date().toISOString(),
      generatedBy: user?.email || "",
      selectedUnitId,
      selectedUnitName: selectedUnit?.name || selectedUnitId,
      units: normalizeBackupValue(units),
      currentUnitSettings: normalizeBackupValue(settings),
      bookings: normalizeBackupValue(bookings),
      allBookings: normalizeBackupValue(allBookings),
      activityLogs: normalizeBackupValue(visibleActivityLogs),
      internalRecords: normalizeBackupValue(visibleInternalRecords),
      siteVisits: normalizeBackupValue(siteVisits),
      summary: {
        selectedUnitBookings: bookings.length,
        allBookings: allBookings.length,
        activityLogs: visibleActivityLogs.length,
        internalRecords: visibleInternalRecords.length,
        siteVisits: siteVisits.length,
        units: units.length,
      },
    };

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const filename = "gelone-backup-completo-" + selectedUnitId + "-" + getToday() + ".json";

    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setMessage("Backup JSON completo creato.");
    addActivityLog("exported_full_backup_json", null, {
      selectedUnitId,
      bookings: bookings.length,
      allBookings: allBookings.length,
      activityLogs: visibleActivityLogs.length,
      internalRecords: visibleInternalRecords.length,
      siteVisits: siteVisits.length,
    });
  }
  async function createInternalRecord(event) {
    event.preventDefault();
    clearMessages();

    const title = String(internalRecordForm.title || "").trim();
    const note = String(internalRecordForm.note || "").trim();

    if (title.length < 3) {
      setError("Inserisci un titolo chiaro per il registro interno.");
      return;
    }

    if (note.length < 5) {
      setError("Inserisci una nota interna più dettagliata.");
      return;
    }

    const linkedBooking =
      bookings.find((booking) => booking.id === internalRecordForm.linkedBookingId) || null;

    try {
      const recordRef = await addDoc(collection(db, "maintenanceLogs"), {
        type: "internal_record",
        unitId: selectedUnitId,
        unitName: selectedUnit?.name || selectedUnitId,
        category: internalRecordForm.category || "nota",
        title,
        note,
        priority: internalRecordForm.priority || "Media",
        status: "open",
        dueDate: internalRecordForm.dueDate || "",
        linkedBookingId: linkedBooking?.id || "",
        linkedGuestName: linkedBooking?.guestName || "",
        linkedCheckIn: linkedBooking?.checkIn || "",
        linkedCheckOut: linkedBooking?.checkOut || "",
        adminEmail: user?.email || "",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await addActivityLog("created_internal_record", null, {
        recordId: recordRef.id,
        category: internalRecordForm.category || "nota",
        priority: internalRecordForm.priority || "Media",
        title,
        linkedBookingId: linkedBooking?.id || "",
        linkedGuestName: linkedBooking?.guestName || "",
      });

      setInternalRecordForm({
        category: "nota",
        title: "",
        note: "",
        priority: "Media",
        dueDate: "",
        linkedBookingId: "",
      });

      setMessage("Nota inserita nel registro interno.");
    } catch (err) {
      console.error(err);
      setError("Errore durante il salvataggio del registro interno.");
    }
  }

  async function setInternalRecordStatus(record, status) {
    clearMessages();

    if (!record?.id) {
      setError("Record interno non valido.");
      return;
    }

    try {
      const updateData = {
        status,
        updatedAt: serverTimestamp(),
      };

      if (status === "closed") {
        updateData.closedAt = serverTimestamp();
        updateData.closedBy = user?.email || "";
      }

      if (status === "open") {
        updateData.reopenedAt = serverTimestamp();
        updateData.reopenedBy = user?.email || "";
      }

      await updateDoc(doc(db, "maintenanceLogs", record.id), updateData);

      await addActivityLog("updated_internal_record_status", null, {
        recordId: record.id,
        title: record.title || "",
        category: record.category || "",
        previousStatus: record.status || "",
        status,
      });

      setMessage(status === "closed" ? "Nota interna chiusa." : "Nota interna riaperta.");
    } catch (err) {
      console.error(err);
      setError("Errore durante l'aggiornamento del registro interno.");
    }
  }

  async function setPreparationStatus(booking, status) {
    clearMessages();

    if (!booking?.id) {
      setError("Prenotazione non valida.");
      return;
    }

    try {
      await updateDoc(doc(db, "bookings", booking.id), {
        preparationStatus: status,
        preparationUpdatedAt: serverTimestamp(),
        preparationUpdatedBy: user?.email || "",
        updatedAt: serverTimestamp(),
      });

      await addActivityLog("updated_preparation_status", booking, {
        preparationStatus: status,
        preparationLabel: getPreparationLabel(status),
        checkOut: booking.checkOut || "",
        nextCheckIn: booking.nextBooking?.checkIn || "",
      });

      setMessage("Stato preparazione aggiornato: " + getPreparationLabel(status) + ".");
    } catch (err) {
      console.error(err);
      setError("Errore durante l'aggiornamento della preparazione alloggio.");
    }
  }

  async function setPreparationCheck(booking, key, checked) {
    clearMessages();

    if (!booking?.id) {
      setError("Prenotazione non valida.");
      return;
    }

    const currentChecks = booking.preparationChecks || {};
    const nextChecks = {
      ...currentChecks,
      [key]: Boolean(checked),
    };

    try {
      await updateDoc(doc(db, "bookings", booking.id), {
        preparationChecks: nextChecks,
        preparationStatus:
          ["cleaning", "bathroom", "kitchen", "linen", "keys", "finalCheck"].every((key) =>
            Boolean(nextChecks[key])
          )
            ? "completed"
            : ["cleaning", "bathroom", "kitchen", "linen", "keys", "finalCheck"].some((key) =>
                  Boolean(nextChecks[key])
                )
              ? "in_progress"
              : "to_do",
        preparationUpdatedAt: serverTimestamp(),
        preparationUpdatedBy: user?.email || "",
        updatedAt: serverTimestamp(),
      });

      await addActivityLog("updated_preparation_check", booking, {
        check: key,
        checked: Boolean(checked),
      });

      setMessage("Controllo preparazione aggiornato.");
    } catch (err) {
      console.error(err);
      setError("Errore durante il salvataggio del controllo preparazione.");
    }
  }

  async function updatePreparationNote(booking) {
    clearMessages();

    if (!booking?.id) {
      setError("Prenotazione non valida.");
      return;
    }

    const note = window.prompt(
      "Nota pulizia/preparazione per " +
        (booking.guestName || "questa prenotazione") +
        ":",
      booking.preparationNote || ""
    );

    if (note === null) return;

    try {
      await updateDoc(doc(db, "bookings", booking.id), {
        preparationNote: String(note || "").trim(),
        preparationUpdatedAt: serverTimestamp(),
        preparationUpdatedBy: user?.email || "",
        updatedAt: serverTimestamp(),
      });

      await addActivityLog("updated_preparation_note", booking, {
        note: String(note || "").trim(),
      });

      setMessage("Nota preparazione aggiornata.");
    } catch (err) {
      console.error(err);
      setError("Errore durante il salvataggio della nota preparazione.");
    }
  }


  async function updateCleaningCost(booking) {
    clearMessages();

    if (!booking?.id) {
      setError("Prenotazione non valida.");
      return;
    }

    const currentAmount =
      booking.cleaningCost === null || booking.cleaningCost === undefined
        ? ""
        : String(booking.cleaningCost).replace(".", ",");

    const amountText = window.prompt(
      "Costo pulizia per " +
        (booking.guestName || "questa prenotazione") +
        ":\n\nInserisci importo in euro. Esempio: 30",
      currentAmount
    );

    if (amountText === null) {
      setMessage("Costo pulizia non modificato.");
      return;
    }

    const amount = cleanMoneyValue(amountText);

    if (!Number.isFinite(amount) || amount < 0) {
      setError("Costo pulizia non valido.");
      return;
    }

    const note = window.prompt(
      "Nota facoltativa sul costo pulizia:",
      booking.cleaningCostNote || ""
    );

    if (note === null) {
      setMessage("Costo pulizia non modificato.");
      return;
    }

    try {
      await updateDoc(doc(db, "bookings", booking.id), {
        cleaningCost: amount,
        cleaningCostNote: String(note || "").trim(),
        cleaningCostUpdatedAt: serverTimestamp(),
        cleaningCostUpdatedBy: user?.email || "",
        updatedAt: serverTimestamp(),
      });

      await addActivityLog("updated_cleaning_cost", booking, {
        cleaningCost: amount,
        cleaningCostNote: String(note || "").trim(),
      });

      setMessage("Costo pulizia salvato: " + formatEuro(amount) + ".");
    } catch (err) {
      console.error(err);
      setError("Errore durante il salvataggio del costo pulizia.");
    }
  }


  async function deleteSelectedUnit() {
    clearMessages();

    const id = sanitizeUnitId(selectedUnitId);
    const unitToDelete = units.find((unit) => unit.id === id) || null;
    const unitName = unitToDelete?.publicName || unitToDelete?.name || id;

    if (!id || !unitToDelete) {
      setError("Seleziona una unità valida da eliminare.");
      return;
    }

    if (id === UNIT_ID) {
      setError("Non puoi eliminare l'unità principale Lunarossa 1. Puoi solo modificarla o disattivarla.");
      return;
    }

    const linkedRows = allBookings.filter((booking) => {
      const bookingUnitId = booking.unitId || UNIT_ID;
      const status = String(booking.status || "");
      return bookingUnitId === id && status !== "cancelled";
    });

    if (linkedRows.length > 0) {
      setError(
        "Non posso eliminare " +
          unitName +
          " perché ha " +
          linkedRows.length +
          " prenotazioni o blocchi collegati. Prima annulla/elimina quelle righe, poi riprova."
      );
      return;
    }

    const confirmed = window.confirm(
      "Vuoi eliminare definitivamente questa unità?\n\n" +
        "Unità: " +
        unitName +
        "\nID: " +
        id +
        "\n\nL'unità sparirà dall'admin e dal calendario multi-alloggio."
    );

    if (!confirmed) {
      setMessage("Eliminazione unità annullata.");
      return;
    }

    const typed = window.prompt(
      "Per confermare scrivi ELIMINA\n\nUnità: " + unitName
    );

    if (String(typed || "").trim().toUpperCase() !== "ELIMINA") {
      setMessage("Eliminazione unità annullata.");
      return;
    }

    const nextUnits = units
      .filter((unit) => unit.id !== id)
      .sort((a, b) => {
        const orderA = Number(a.sortOrder || 999);
        const orderB = Number(b.sortOrder || 999);
        if (orderA === orderB) return String(a.name || "").localeCompare(String(b.name || ""));
        return orderA - orderB;
      });

    if (nextUnits.length === 0) {
      setError("Non puoi eliminare tutte le unità. Deve restare almeno un alloggio.");
      return;
    }

    try {
      await setDoc(
        doc(db, "settings", "units"),
        {
          items: nextUnits,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await addActivityLog("deleted_unit", null, {
        deletedUnitId: id,
        deletedUnitName: unitName,
        remainingUnits: nextUnits.length,
      });

      const nextSelectedUnit = nextUnits[0] || DEFAULT_UNIT;
      setUnits(nextUnits);
      setSelectedUnitId(nextSelectedUnit.id || UNIT_ID);
      setUnitForm(createUnitForm(nextSelectedUnit));
      setMessage("Unità eliminata: " + unitName + ".");
    } catch (err) {
      console.error(err);
      setError("Errore durante l'eliminazione dell'unità.");
    }
  }

  async function addActivityLog(action, booking = null, details = {}) {
    try {
      await addDoc(collection(db, "maintenanceLogs"), {
        type: "admin_activity",
        action,
        unitId: booking?.unitId || selectedUnitId,
        unitName: booking?.unitName || selectedUnit?.name || selectedUnitId,
        bookingId: booking?.id || "",
        guestName: booking?.guestName || "",
        guestEmail: booking?.guestEmail || "",
        guestPhone: booking?.guestPhone || "",
        checkIn: booking?.checkIn || "",
        checkOut: booking?.checkOut || "",
        status: booking?.status || "",
        paymentStatus: booking?.paymentStatus || "",
        adminEmail: user?.email || "",
        details,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn("Log attività non salvato:", err);
    }
  }

  async function getOccupiedNights(nights) {
    const snapshots = await Promise.all(
      nights.map((night) => getDoc(doc(db, "nights", `${selectedUnitId}_${night}`)))
    );

    return snapshots
      .filter((snapshot) => {
        if (!snapshot.exists()) return false;
        const data = snapshot.data();
        return data?.status !== "cancelled";
      })
      .map((snapshot) => snapshot.data()?.date)
      .filter(Boolean);
  }


  async function sendGuestBookingEmail(endpoint, booking, extraBody = {}) {
    if (!booking?.id) {
      return {
        sent: false,
        reason: "Prenotazione non valida.",
      };
    }

    if (!String(booking.guestEmail || "").trim()) {
      return {
        sent: false,
        reason: "Email ospite mancante.",
      };
    }

    try {
      const token = await getIdToken(user, true);
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          bookingId: booking.id,
          ...extraBody,
        }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok || !data?.ok) {
        return {
          sent: false,
          reason:
            data?.message ||
            data?.error ||
            "Email non inviata per errore tecnico.",
        };
      }

      return data.emailNotification || {
        sent: false,
        reason: "Risposta email non valida.",
      };
    } catch (err) {
      console.error("Errore invio email ospite:", err);

      return {
        sent: false,
        reason: err?.message || "Errore tecnico durante invio email ospite.",
      };
    }
  }

  function getEmailResultMessage(emailResult, sentText, notSentPrefix) {
    if (emailResult?.sent) {
      return sentText;
    }

    return `${notSentPrefix}: ${emailResult?.reason || "motivo non disponibile"}`;
  }

  async function resendCancellationEmail(booking) {
    clearMessages();

    if (!booking?.id) {
      setError("Seleziona una prenotazione valida.");
      return;
    }

    if (booking.status !== "cancelled") {
      setError("L'email annullamento si può inviare solo dopo aver annullato la prenotazione.");
      return;
    }

    if (!String(booking.guestEmail || "").trim()) {
      setError("Email ospite mancante. Inserisci e salva l'email prima di inviare l'annullamento.");
      return;
    }

    const currentReason =
      booking.cancellationEmail?.reason ||
      booking.cancellationReason ||
      "Prenotazione annullata dalla struttura.";

    const reason = window.prompt(
      "Motivo annullamento da inviare all'ospite:",
      currentReason
    );

    if (reason === null) {
      setMessage("Invio email annullamento interrotto.");
      return;
    }

    const cleanReason = String(reason || "").trim();

    if (!cleanReason) {
      setError("Inserisci un motivo annullamento prima di inviare l'email.");
      return;
    }

    const confirmed = window.confirm(
      "Vuoi inviare l'email di annullamento a " +
        (booking.guestEmail || "-") +
        "?\n\nOspite: " +
        (booking.guestName || "-") +
        "\nDate: " +
        formatDate(booking.checkIn) +
        " - " +
        formatDate(booking.checkOut) +
        "\n\nMotivo:\n" +
        cleanReason
    );

    if (!confirmed) {
      setMessage("Invio email annullamento interrotto.");
      return;
    }

    try {
      const emailResult = await sendGuestBookingEmail(
        "/api/send-cancellation-email",
        booking,
        {
          reason: cleanReason,
          manualResend: true,
        }
      );

      await addActivityLog("resent_cancellation_email", booking, {
        guestEmailNotification: emailResult,
        reason: cleanReason,
        manualResend: true,
      });

      setMessage(
        getEmailResultMessage(
          emailResult,
          "Email annullamento inviata all'ospite.",
          "Email annullamento non inviata"
        )
      );
    } catch (err) {
      console.error(err);
      setError("Errore durante l'invio manuale dell'email annullamento.");
    }
  }

  useEffect(()=>{
    if(!isAdmin){setEmailPolicyReady(false);return;}
    return onSnapshot(doc(db,"privateSettings",EMAIL_POLICY_DOC),{includeMetadataChanges:true},snap=>{
      setEmailPolicy(normalizeEmailPolicy(snap.exists()?snap.data():{}));
      setEmailPolicyReady(!snap.metadata.fromCache && !snap.metadata.hasPendingWrites);
    },()=>setEmailPolicyReady(false));
  },[isAdmin]);
  async function saveEmailPolicy(){
    if(!emailPolicyReady || emailPolicySaving || !window.confirm("Salvare le autorizzazioni email per tutti gli alloggi?"))return;
    setEmailPolicySaving(true);
    try{
      await setDoc(doc(db,"privateSettings",EMAIL_POLICY_DOC),{...normalizeEmailPolicy(emailPolicy),updatedAt:serverTimestamp(),updatedBy:user?.email||""},{merge:true});
      setMessage("Autorizzazioni email salvate. Nessuna email inviata.");
    }catch{setError("Autorizzazioni email non salvate.");}
    finally{setEmailPolicySaving(false);}
  }
  async function notifyBookingCreated(bookingId){
    try{
      const token=await getIdToken(user,true);
      const response=await fetch("/api/send-confirmation-email",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({bookingId,notifyInternal:true})});
      const data=await response.json();
      return response.ok && data.ok ? data : {emailNotification:{sent:false,reason:"Invio non riuscito"},internalEmailNotification:{sent:false,reason:"Invio non riuscito"}};
    }catch{return {emailNotification:{sent:false,reason:"Invio non riuscito"},internalEmailNotification:{sent:false,reason:"Invio non riuscito"}};}
  }

  async function saveSettings(options = {}) {
    if (syncSettingsLoadedUnit !== selectedUnitId || !units.some(unit => unit.id === selectedUnitId)) {
      setError("Seleziona un alloggio specifico e attendi il caricamento delle impostazioni.");
      return false;
    }
    if (!options.silent) {
      clearMessages();
    }

    try {
      const batch = writeBatch(db);

      const publicSettingsDocId = selectedUnitId === UNIT_ID ? "pms" : `pms_${selectedUnitId}`;
      const privateSettingsDocId = selectedUnitId === UNIT_ID ? "pms" : selectedUnitId;

      batch.set(doc(db, "settings", publicSettingsDocId), {
        checkInTime: settings.checkInTime || defaultSettings.checkInTime,
        checkOutTime: settings.checkOutTime || defaultSettings.checkOutTime,
        maxGuests: Number(settings.maxGuests || selectedUnit.maxGuests || defaultSettings.maxGuests),
        nightlyRate: Number(settings.nightlyRate || defaultSettings.nightlyRate),
        cleaningFee: Number(settings.cleaningFee || 0),
        minimumNights: Number(settings.minimumNights || defaultSettings.minimumNights),
        depositPercent: Number(settings.depositPercent || defaultSettings.depositPercent),
        directRateText: settings.directRateText || defaultSettings.directRateText,

        directPaymentEnabled: Boolean(settings.directPaymentEnabled),
wifiName: settings.wifiName || "",
        wifiPassword: settings.wifiPassword || "",
        unitId: selectedUnitId,
        unitName: selectedUnit.name,
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, "privateSettings", privateSettingsDocId), {
        bookingIcalUrl: settings.bookingIcalUrl || "",
        airbnbIcalUrl: settings.airbnbIcalUrl || "",
        bookingIcalAuthorized: settings.bookingIcalAuthorized ?? (selectedUnitId === UNIT_ID),
        bookingIcalAutomatic: (settings.bookingIcalAuthorized ?? (selectedUnitId === UNIT_ID)) && (settings.bookingIcalAutomatic ?? (selectedUnitId === UNIT_ID)),
        airbnbIcalAuthorized: settings.airbnbIcalAuthorized === true,
        airbnbIcalAutomatic: settings.airbnbIcalAuthorized === true && settings.airbnbIcalAutomatic === true,
        welcomateUrl: settings.welcomateUrl || "",
        notificationEmail: settings.notificationEmail || "info@gelone.it",
        unitId: selectedUnitId,
        unitName: selectedUnit.name,
        updatedAt: serverTimestamp(),
      });

      await batch.commit();

      if (!options.silent) {
        await addActivityLog("updated_settings", null, {
          nightlyRate: Number(settings.nightlyRate || defaultSettings.nightlyRate),
          cleaningFee: Number(settings.cleaningFee || 0),
          minimumNights: Number(settings.minimumNights || defaultSettings.minimumNights),
          depositPercent: Number(settings.depositPercent || defaultSettings.depositPercent),
          directPaymentEnabled: Boolean(settings.directPaymentEnabled),
        });
      }

      if (!options.silent) {
        const savedTime = new Intl.DateTimeFormat("it-IT", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }).format(new Date());
        setSettingsSavedAt(savedTime);
        setMessage(`Impostazioni salvate alle ${savedTime}.`);
      }

      return true;
    } catch (err) {
      console.error(err);
      if (!options.silent) {
        setSettingsSavedAt("");
        setError("Errore durante il salvataggio delle impostazioni.");
      }

      return false;
    }
  }

  async function checkDailyBackup(run = false) {
    if (backupLoading || !user) return;
    if (run && !window.confirm("Verificare il backup di oggi e crearlo se non esiste? Nessuna prenotazione sarà modificata.")) return;
    setBackupLoading(true);
    setDailyBackup(null);
    clearMessages();
    try {
      const token = await getIdToken(user, true);
      const response = await fetch("/api/cron-sync-calendars?mode=" + (run ? "backup-run" : "backup-status"), {
        method: run ? "POST" : "GET",
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
      });
      const result = await response.json();
      setDailyBackup(result);
      if (!response.ok) setError("Verifica backup non completata: " + (result.state || "errore tecnico"));
      else if (result.verified === true) setMessage("Backup verificato: " + result.documents + " documenti, " + result.collections + " collezioni.");
    } catch (error) {
      setDailyBackup({ ok: false, state: "verification_failed" });
      setError("Impossibile verificare il backup. Riprova.");
    } finally { setBackupLoading(false); }
  }

  async function syncCalendars() {
    if (!window.confirm("Sincronizzare ora soltanto i portali autorizzati per l'alloggio selezionato?")) return;
    clearMessages();
    setSyncLoading(true);

    try {
      const saved = await saveSettings({ silent: true });

      if (!saved) {
        setError("Non riesco a salvare i link iCal prima della sincronizzazione.");
        return;
      }

      const token = await getIdToken(user, true);
      const response = await fetch("/api/sync-calendars", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ unitId: selectedUnitId }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.ok) {
        if (data?.totals) setSyncResult(data);
        setError(
          data?.message || "Errore durante la sincronizzazione dei calendari esterni."
        );
        return;
      }

      setSyncResult(data);

      const totals = data.totals || {};
      await addActivityLog("synced_calendars", null, {
        imported: totals.imported || data.importedBookings || 0,
        skippedDuplicate: totals.skippedDuplicate || 0,
        skippedConflict: totals.skippedConflict || data.skippedNights || 0,
      });

      setMessage(
        `Sincronizzazione completata: ${totals.imported || data.importedBookings || 0} eventi importati, ${totals.skippedDuplicate || 0} duplicati evitati, ${totals.skippedConflict || data.skippedNights || 0} conflitti protetti.`
      );
    } catch (err) {
      console.error(err);
      setError("Errore tecnico durante la sincronizzazione calendari.");
    } finally {
      setSyncLoading(false);
    }
  }

  async function cleanupGhostNights() {
    setError("");
    setCleanupResult(null);
    setMessage("Pulizia notti fantasma disattivata sul piano Vercel Hobby. Prenotazioni, calendario, email e pagamenti restano attivi.");
    return;
    clearMessages();

    const selectedUnitName =
      selectedUnit.publicName || selectedUnit.name || selectedUnitId;

    const confirmed = window.confirm(
      "Vuoi controllare e cancellare le notti fantasma per " +
        selectedUnitName +
        "?\n\nLe prenotazioni vere e i blocchi manuali attivi non vengono toccati."
    );

    if (!confirmed) return;

    try {
      setCleanupLoading(true);

      const token = await getIdToken(user, true);
      const response = await fetch("/api/cleanup-ghost-nights", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ unitId: selectedUnitId }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.ok) {
        setError(
          data?.message ||
            "Errore durante la pulizia delle notti fantasma."
        );
        return;
      }

      setCleanupResult(data);
      await addActivityLog("cleanup_ghost_nights", null, {
        scannedCount: data.scannedCount || 0,
        ghostCount: data.ghostCount || 0,
        deletedCount: data.deletedCount || 0,
        keptCount: data.keptCount || 0,
      });

      setMessage(
        data.message ||
          "Pulizia completata. Controlla il riepilogo nella sezione Manutenzione."
      );
    } catch (err) {
      console.error(err);
      setError("Errore tecnico durante la pulizia notti fantasma.");
    } finally {
      setCleanupLoading(false);
    }
  }

  async function createBooking(event) {
    event.preventDefault();
    clearMessages();

    if (!newBooking.checkIn || !newBooking.checkOut) {
      setError("Inserisci data arrivo e data partenza.");
      return;
    }

    if (newBooking.checkOut <= newBooking.checkIn) {
      setError("La partenza deve essere successiva all'arrivo.");
      return;
    }

    const nights = getNightDates(newBooking.checkIn, newBooking.checkOut);

    try {
      if (!units.some((unit) => unit.id === selectedUnitId)) throw new Error("Seleziona un alloggio specifico.");
      const occupied = await getOccupiedNights(nights);

      if (occupied.length > 0) {
        setError(
          `Almeno una notte risulta già occupata: ${occupied.map(formatDate).join(", ")}.`
        );
        return;
      }

      const bookingRef = doc(collection(db, "bookings"));
      const bookingData = {
        unitId: selectedUnitId,
        unitName: selectedUnit.name,
        guestName: newBooking.guestName || "Prenotazione manuale",
        guestEmail: newBooking.guestEmail || "",
        guestPhone: newBooking.guestPhone || "",
        checkIn: newBooking.checkIn,
        checkOut: newBooking.checkOut,
        guests: Number(newBooking.guests || 1),
        source: newBooking.source,
        status: newBooking.status,
        totalPrice: cleanMoneyValue(newBooking.totalPrice),
        depositAmount: cleanMoneyValue(newBooking.depositAmount),
        paymentStatus: newBooking.paymentStatus || "unpaid",
        welcomateStatus: newBooking.welcomateStatus || "to_send",
        notes: newBooking.notes || "",
        internalNotes: "",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      await runTransaction(db, async (tx) => {
        const refs = nights.map((night) => doc(db, "nights", `${selectedUnitId}_${night}`));
        const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
        if (snapshots.some((snap) => snap.exists() && !["cancelled", "canceled", "deleted", "available", "rejected", "declined"].includes(String(snap.data()?.status || "").toLowerCase()))) {
          throw new Error("Le date non sono più disponibili: aggiorna il calendario.");
        }
        tx.set(bookingRef, bookingData);
        nights.forEach((night, index) => {
          tx.set(refs[index], {
          unitId: selectedUnitId,
          date: night,
          bookingId: bookingRef.id,
          status: newBooking.status,
          source: newBooking.source,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          });
        });
      });

      await addActivityLog("created_booking", {
        id: bookingRef.id,
        unitId: selectedUnitId,
        unitName: selectedUnit.name,
        guestName: newBooking.guestName || "Prenotazione manuale",
        guestEmail: newBooking.guestEmail || "",
        guestPhone: newBooking.guestPhone || "",
        checkIn: newBooking.checkIn,
        checkOut: newBooking.checkOut,
        status: newBooking.status,
        paymentStatus: newBooking.paymentStatus || "unpaid",
      }, {
        source: newBooking.source,
        guests: Number(newBooking.guests || 1),
        totalPrice: cleanMoneyValue(newBooking.totalPrice),
        depositAmount: cleanMoneyValue(newBooking.depositAmount),
      });

      setNewBooking({
        guestName: "",
        guestEmail: "",
        guestPhone: "",
        checkIn: getToday(),
        checkOut: "",
        guests: 2,
        source: "manual",
        status: "confirmed_direct",
        totalPrice: "",
        depositAmount: "",
        paymentStatus: "unpaid",
        welcomateStatus: "to_send",
        notes: "",
      });

      const notifications = await notifyBookingCreated(bookingRef.id);
      setMessage("Prenotazione inserita e notti bloccate. " + (notifications.internalEmailNotification?.sent ? "Avviso staff inviato. " : "Avviso staff non inviato. ") + (notifications.emailNotification?.sent ? "Conferma ospite inviata." : "Conferma ospite non inviata."));
      setActiveTab("calendar");
    } catch (err) {
      console.error(err);
      setError("Operazione non completata: " + describeBookingError(err));
    }
  }

  async function createBlock(event) {
    event.preventDefault();
    clearMessages();

    if (!blockForm.checkIn || !blockForm.checkOut) {
      setError("Inserisci data inizio e data fine blocco.");
      return;
    }

    if (blockForm.checkOut <= blockForm.checkIn) {
      setError("La data fine deve essere successiva alla data inizio.");
      return;
    }

    const nights = getNightDates(blockForm.checkIn, blockForm.checkOut);

    try {
      if (!units.some((unit) => unit.id === selectedUnitId)) throw new Error("Seleziona un alloggio specifico.");
      const occupied = await getOccupiedNights(nights);

      if (occupied.length > 0) {
        setError(
          `Non posso bloccare: alcune notti risultano già occupate (${occupied
            .map(formatDate)
            .join(", ")}).`
        );
        return;
      }

      const bookingRef = doc(collection(db, "bookings"));
      const bookingData = {
        unitId: selectedUnitId,
        unitName: selectedUnit.name,
        guestName: "Blocco manuale",
        guestEmail: "",
        guestPhone: "",
        checkIn: blockForm.checkIn,
        checkOut: blockForm.checkOut,
        guests: 0,
        source: "manual",
        status: "blocked",
        totalPrice: null,
        depositAmount: null,
        paymentStatus: "unpaid",
        welcomateStatus: "not_needed",
        notes: blockForm.notes || "",
        internalNotes: "",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      await runTransaction(db, async (tx) => {
        const refs = nights.map((night) => doc(db, "nights", `${selectedUnitId}_${night}`));
        const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
        if (snapshots.some((snap) => snap.exists() && !["cancelled", "canceled", "deleted", "available", "rejected", "declined"].includes(String(snap.data()?.status || "").toLowerCase()))) {
          throw new Error("Le date non sono più disponibili: aggiorna il calendario.");
        }
        tx.set(bookingRef, bookingData);
        nights.forEach((night, index) => {
          tx.set(refs[index], {
          unitId: selectedUnitId,
          date: night,
          bookingId: bookingRef.id,
          status: "blocked",
          source: "manual",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          });
        });
      });

      await addActivityLog("created_block", {
        id: bookingRef.id,
        unitId: selectedUnitId,
        unitName: selectedUnit.name,
        guestName: "Blocco manuale",
        checkIn: blockForm.checkIn,
        checkOut: blockForm.checkOut,
        status: "blocked",
        paymentStatus: "unpaid",
      }, {
        notes: blockForm.notes || "",
      });

      setBlockForm({
        checkIn: getToday(),
        checkOut: "",
        notes: "",
      });

      setMessage("Date bloccate.");
      setActiveTab("calendar");
    } catch (err) {
      console.error(err);
      setError("Operazione non completata: " + describeBookingError(err));
    }
  }

  async function convertManualBlock(booking) {
    if (!canConfirmManualBlock(booking) || bookingDetailSaving) return;
    clearMessages();
    if (!String(booking.guestName || "").trim() || String(booking.guestName).trim().toLowerCase() === "blocco manuale") {
      setSelectedBookingId(booking.id);
      setActiveTab("calendar");
      setError("Inserisci il nome dell'ospite e premi Salva dettagli prima di confermare.");
      return;
    }
    const count = window.prompt("Numero ospiti:", String(Number(booking.guests) > 0 ? booking.guests : 2));
    if (count === null) return;
    const guests = Number(count);
    if (!Number.isSafeInteger(guests) || guests < 1 || guests > 100) {
      setError("Numero ospiti non valido.");
      return;
    }
    if (!window.confirm("Trasformare il blocco in prenotazione confermata? Le date restano occupate. Saranno utilizzati i dati ospite e il prezzo già salvati. Nessun pagamento sarà eseguito. Le email seguono le autorizzazioni salvate.")) return;
    setBookingDetailSaving(true);
    try {
      const unitId = booking.unitId || UNIT_ID;
      const nights = getNightDates(booking.checkIn, booking.checkOut);
      const auditRef = doc(collection(db, "maintenanceLogs"));
      await runTransaction(db, tx => confirmManualBlock({
        tx, bookingRef: doc(db, "bookings", booking.id), nightRef: date => doc(db, "nights", unitId + "_" + date),
        booking, unitId, nights, guests, auditRef, actor: user?.email || "", serverTimestamp,
      }));
      const notifications = await notifyBookingCreated(booking.id);
      const text = "Blocco trasformato in prenotazione confermata. Le date sono rimaste occupate. " + (notifications.emailNotification?.sent ? "Conferma ospite inviata. " : "Conferma ospite non inviata. ") + (notifications.internalEmailNotification?.sent ? "Avviso staff inviato." : "Avviso staff non inviato.");
      setMessage(text);
      setBookingDetailFeedback({bookingId: booking.id, kind: "success", text});
    } catch (error) {
      const text = "Conversione non completata: " + describeBookingError(error);
      setError(text);
      setBookingDetailFeedback({bookingId: booking.id, kind: "error", text});
    } finally { setBookingDetailSaving(false); }
  }

  async function confirmBooking(booking) {
    clearMessages();

    if (!booking?.id) {
      setError("Seleziona una prenotazione valida.");
      return;
    }

    try {
      await runTransaction(db, async (tx) => {
      const bookingRef = doc(db, "bookings", booking.id);
      const current = await tx.get(bookingRef);
      if (!current.exists() || !["pending_direct", "pending", "pending_payment"].includes(current.data()?.status) ||
          current.data()?.checkIn !== booking.checkIn || current.data()?.checkOut !== booking.checkOut) {
        throw new Error("Prenotazione non più confermabile: ricarica la pagina.");
      }
      const unitId = current.data()?.unitId || UNIT_ID;
      const dates = getNightDates(booking.checkIn, booking.checkOut);
      const refs = dates.map((night) => doc(db, "nights", `${unitId}_${night}`));
      const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
      if (snapshots.some((snap) => snap.exists() && snap.data()?.bookingId !== booking.id)) {
        throw new Error("Conflitto di disponibilità: una notte appartiene a un'altra prenotazione.");
      }
      tx.update(bookingRef, {
        status: "confirmed_direct",
        confirmedAt: serverTimestamp(),
        confirmedBy: user?.email || "",
        updatedAt: serverTimestamp(),
      });

      dates.forEach((night, index) => {
        tx.set(
          refs[index],
          {
            unitId,
            date: night,
            bookingId: booking.id,
            status: "confirmed_direct",
            source: booking.source || "manual",
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      });

      });

      const emailResult = await sendGuestBookingEmail("/api/send-confirmation-email",booking);
      await addActivityLog("confirmed_booking",booking,{guestEmailNotification:emailResult});
      setMessage(getEmailResultMessage(emailResult,"Prenotazione confermata ed email inviata.","Prenotazione confermata, email non inviata"));
    } catch (err) {
      console.error(err);
      setError("Conferma non completata: " + describeBookingError(err));
    }
  }

  async function resendConfirmationEmail(booking) {
    clearMessages();

    if (!booking?.id) {
      setError("Seleziona una prenotazione valida.");
      return;
    }

    if (booking.status === "cancelled" || booking.status === "blocked") {
      setError("Non puoi inviare conferma email per una prenotazione annullata o un blocco.");
      return;
    }

    if (!String(booking.guestEmail || "").trim()) {
      setError("Email ospite mancante. Inserisci e salva l'email prima di inviare la conferma.");
      return;
    }

    const confirmed = window.confirm(
      "Vuoi inviare la conferma prenotazione a " +
        (booking.guestEmail || "-") +
        "?\n\nOspite: " +
        (booking.guestName || "-") +
        "\nDate: " +
        formatDate(booking.checkIn) +
        " - " +
        formatDate(booking.checkOut)
    );

    if (!confirmed) {
      setMessage("Invio email conferma interrotto.");
      return;
    }

    try {
      const emailResult = await sendGuestBookingEmail(
        "/api/send-confirmation-email",
        booking,
        { manualResend: true }
      );

      await addActivityLog("resent_confirmation_email", booking, {
        guestEmailNotification: emailResult,
        manualResend: true,
      });

      setMessage(
        getEmailResultMessage(
          emailResult,
          "Email conferma inviata all'ospite.",
          "Email conferma non inviata"
        )
      );
    } catch (err) {
      console.error(err);
      setError("Errore durante l'invio manuale della conferma email.");
    }
  }

  function hasSensitivePayment(booking) {
    return ["paid", "deposit_paid", "pending"].includes(String(booking?.paymentStatus || ""));
  }

  function buildDangerPaymentWarning(booking) {
    if (!hasSensitivePayment(booking)) return "";

    return (
      "\n\nATTENZIONE: questa prenotazione risulta con pagamento/caparra/link in corso." +
      "\nStato pagamento: " +
      getPaymentLabel(booking.paymentStatus) +
      "\nTotale: " +
      formatEuro(booking.totalPrice) +
      "\nCaparra: " +
      formatEuro(booking.depositAmount)
    );
  }

  // Transazione atomica: libera solo le notti ancora appartenenti alla prenotazione.
  async function mutateBookingAndOwnedNights(booking, cancelledFields = null) {
    const unitId = booking.unitId || UNIT_ID;
    const bookingRef = doc(db, "bookings", booking.id);
    const nightRefs = getNightDates(booking.checkIn, booking.checkOut)
      .map((night) => doc(db, "nights", unitId + "_" + night));
    return runTransaction(db, async (tx) => {
      const current = await tx.get(bookingRef);
      if (!current.exists()) throw new Error("Prenotazione già rimossa: ricarica la pagina.");
      const snapshots = await Promise.all(nightRefs.map((ref) => tx.get(ref)));
      const owned = snapshots.filter((snap) => snap.exists() && snap.data()?.bookingId === booking.id);
      if (cancelledFields) tx.update(bookingRef, cancelledFields);
      else tx.delete(bookingRef);
      owned.forEach((snap) => tx.delete(snap.ref));
      return owned.length;
    });
  }

  function describeBookingError(err) {
    const code = String(err?.code || "");
    if (code.includes("permission-denied")) return "Firebase ha negato l'operazione: controlla accesso amministratore e regole Firestore.";
    if (code.includes("unavailable")) return "Firebase non raggiungibile: riprova quando la connessione è disponibile.";
    if (code.includes("aborted") || code.includes("failed-precondition")) return "La prenotazione è stata modificata nel frattempo: ricarica e riprova.";
    return String(err?.message || "Errore tecnico imprevisto.");
  }

  async function cancelBooking(booking) {
    clearMessages();

    if (!booking?.id) {
      setError("Seleziona una prenotazione valida.");
      return;
    }

    if (booking.externalKey && ["booking_ical", "airbnb_ical"].includes(String(booking.source || ""))) {
      const doneOnSource = window.confirm(
        "Questa prenotazione proviene da Booking/Airbnb. Annullala prima sulla piattaforma originale per evitare doppie prenotazioni.\n\nHai già annullato sul portale?"
      );
      if (!doneOnSource) {
        setMessage("Annullamento interrotto: controlla prima la piattaforma di origine.");
        return;
      }
    }

    const reason = window.prompt(
      "Motivo obbligatorio per annullare la prenotazione di " +
        (booking.guestName || "questo ospite") +
        ".\n\nQuesta azione libera le notti e modifica la disponibilità pubblica." +
        buildDangerPaymentWarning(booking) +
        "\n\nScrivi il motivo dell'annullamento:"
    );

    if (reason === null) {
      setMessage("Annullamento interrotto.");
      return;
    }

    const cleanReason = String(reason || "").trim();

    if (cleanReason.length < 5) {
      setError("Annullamento non eseguito: devi inserire un motivo chiaro, almeno 5 caratteri.");
      return;
    }

    const confirmed = window.confirm(
      "Confermi annullamento prenotazione?\n\n" +
        "Ospite: " +
        (booking.guestName || "-") +
        "\nDate: " +
        formatDate(booking.checkIn) +
        " - " +
        formatDate(booking.checkOut) +
        "\nMotivo: " +
        cleanReason +
        "\n\nLe notti verranno liberate nel calendario pubblico."
    );

    if (!confirmed) {
      setMessage("Annullamento interrotto.");
      return;
    }

    try {
      const nightsReleased = await mutateBookingAndOwnedNights(booking, {
        status: "cancelled",
        cancellationReason: cleanReason,
        cancellationPreviousStatus: booking.status || "",
        cancellationPreviousPaymentStatus: booking.paymentStatus || "",
        cancelledAt: serverTimestamp(),
        cancelledBy: user?.email || "",
        updatedAt: serverTimestamp(),
      });

      const emailResult = await sendGuestBookingEmail("/api/send-cancellation-email",booking,{reason:cleanReason,automatic:true});

      await addActivityLog("cancelled_booking", booking, {
        reason: cleanReason,
        previousStatus: booking.status || "",
        previousPaymentStatus: booking.paymentStatus || "",
        previousPaymentLabel: getPaymentLabel(booking.paymentStatus),
        totalPrice: booking.totalPrice ?? null,
        depositAmount: booking.depositAmount ?? null,
        nightsReleased,
        sensitivePayment: hasSensitivePayment(booking),
        guestEmailNotification: emailResult,
      });

      setMessage(getEmailResultMessage(emailResult,"Prenotazione annullata, notti liberate ed email inviata.","Prenotazione annullata e notti liberate, email non inviata"));
    } catch (err) {
      console.error(err);
      setError("Annullamento non riuscito: " + describeBookingError(err));
    }
  }

  async function deleteBookingForever(booking) {
    clearMessages();

    if (!booking?.id) {
      setError("Seleziona una prenotazione valida.");
      return;
    }

    if (booking.externalKey && ["booking_ical", "airbnb_ical"].includes(String(booking.source || ""))) {
      setError("Prenotazione iCal da Booking/Airbnb: la rimozione definitiva la potrebbe reimportare. Annulla prima sul portale e poi usa ANNULLA nel PMS: la prenotazione resta come riferimento anti-duplicazione.");
      return;
    }

    const reason = window.prompt(
      "Motivo eliminazione DEFINITIVA per " +
        (booking.guestName || "questa prenotazione") +
        ".\n\nQuesta azione cancella la prenotazione dall'Admin e libera le notti." +
        buildDangerPaymentWarning(booking) +
        "\n\nScrivi il motivo:"
    );

    if (reason === null) {
      setMessage("Eliminazione interrotta.");
      return;
    }

    const cleanReason = String(reason || "").trim();

    if (cleanReason.length < 5) {
      setError("Eliminazione non eseguita: devi inserire un motivo chiaro, almeno 5 caratteri.");
      return;
    }

    const confirmationText = window.prompt(
      "CONFERMA FORTE\n\n" +
        "Per eliminare definitivamente la prenotazione di " +
        (booking.guestName || "-") +
        " dal " +
        formatDate(booking.checkIn) +
        " al " +
        formatDate(booking.checkOut) +
        ", scrivi esattamente: ELIMINA"
    );

    if (String(confirmationText || "").trim().toUpperCase() !== "ELIMINA") {
      setError("Eliminazione bloccata: non hai scritto ELIMINA.");
      return;
    }

    const confirmed = window.confirm(
      "Ultima conferma.\n\n" +
        "La prenotazione verrà eliminata definitivamente.\n" +
        "Le notti verranno liberate.\n" +
        "Il log conserverà motivo, stato e pagamento precedente.\n\n" +
        "Procedere?"
    );

    if (!confirmed) {
      setMessage("Eliminazione interrotta.");
      return;
    }

    try {
      const nightsReleased = await mutateBookingAndOwnedNights(booking);

      await addActivityLog("deleted_booking", booking, {
        reason: cleanReason,
        previousStatus: booking.status || "",
        previousPaymentStatus: booking.paymentStatus || "",
        previousPaymentLabel: getPaymentLabel(booking.paymentStatus),
        totalPrice: booking.totalPrice ?? null,
        depositAmount: booking.depositAmount ?? null,
        nightsReleased,
        sensitivePayment: hasSensitivePayment(booking),
        strongConfirmation: "ELIMINA",
      });

      if (selectedBookingId === booking.id) {
        setSelectedBookingId("");
      }

      setMessage("Prenotazione eliminata definitivamente con log di sicurezza registrato.");
    } catch (err) {
      console.error(err);
      setError("Eliminazione non riuscita: " + describeBookingError(err));
    }
  }

  async function saveBookingDetails(event) {
    event.preventDefault();
    if (bookingDetailSaving) return;
    clearMessages();
    const bookingId = selectedBookingId;
    const reportDetailError = (text) => {
      setError(text);
      setBookingDetailFeedback({ bookingId, kind: "error", text });
    };
    const reportDetailMessage = (text, kind = "success") => {
      setMessage(text);
      setBookingDetailFeedback({ bookingId, kind, text });
    };
    setBookingDetailFeedback(null);

    if (!selectedBooking) {
      reportDetailError("Seleziona una prenotazione.");
      return;
    }

    const oldCheckIn = String(selectedBooking.checkIn || "");
    const oldCheckOut = String(selectedBooking.checkOut || "");
    const newCheckIn = String(detailForm.checkIn || "").trim();
    const newCheckOut = String(detailForm.checkOut || "").trim();
    const isoDate = /^\d{4}-\d{2}-\d{2}$/;

    if (!isoDate.test(newCheckIn) || !isoDate.test(newCheckOut)) {
      reportDetailError("Date non valide. Usa il formato AAAA-MM-GG.");
      return;
    }

    if (newCheckOut <= newCheckIn) {
      reportDetailError("La partenza deve essere successiva all'arrivo.");
      return;
    }

    const datesChanged = newCheckIn !== oldCheckIn || newCheckOut !== oldCheckOut;

    if (datesChanged && !canEditBookingDates(selectedBooking)) {
      reportDetailError("Non puoi modificare le date di una prenotazione annullata o di un blocco importato.");
      return;
    }

    const oldNights = getNightDates(oldCheckIn, oldCheckOut);
    const newNights = getNightDates(newCheckIn, newCheckOut);

    if (datesChanged && newNights.length === 0) {
      reportDetailError("Intervallo date non valido.");
      return;
    }

    const unitId = selectedBooking.unitId || selectedUnitId;
    const addedNights = newNights.filter((night) => !oldNights.includes(night));
    const releasedNights = oldNights.filter((night) => !newNights.includes(night));

    setBookingDetailSaving(true);
    setBookingDetailFeedback({ bookingId, kind: "pending", text: "Salvataggio in corso..." });
    try {
      if (datesChanged) {
        const externalWarning =
          ["booking", "airbnb", "booking_ical", "airbnb_ical", "imported_ical"].includes(
            String(selectedBooking.source || selectedBooking.status || "")
          )
            ? "\n\nATTENZIONE: se arriva da Booking/Airbnb, modifica anche lì. Una sincronizzazione futura potrebbe rimettere le vecchie date."
            : "";

        const confirmed = window.confirm(
          "Confermi modifica date?\n\n" +
            "Ospite: " +
            (selectedBooking.guestName || "-") +
            "\nDa: " +
            formatDate(oldCheckIn) +
            " → " +
            formatDate(oldCheckOut) +
            " (" +
            oldNights.length +
            " notti)" +
            "\nA: " +
            formatDate(newCheckIn) +
            " → " +
            formatDate(newCheckOut) +
            " (" +
            newNights.length +
            " notti)" +
            "\n\nNotti liberate: " +
            releasedNights.length +
            "\nNotti nuove occupate: " +
            addedNights.length +
            externalWarning
        );

        if (!confirmed) {
          reportDetailMessage("Modifica date interrotta. Nessuna modifica salvata.", "info");
          return;
        }
      }

      const bookingUpdate = {
        guestName: detailForm.guestName || "",
        guestEmail: detailForm.guestEmail || "",
        guestPhone: detailForm.guestPhone || "",
        checkIn: newCheckIn,
        checkOut: newCheckOut,
        nights: newNights.length,
        totalPrice: cleanMoneyValue(detailForm.totalPrice),
        depositAmount: cleanMoneyValue(detailForm.depositAmount),
        paymentStatus: detailForm.paymentStatus || "unpaid",
        welcomateStatus: detailForm.welcomateStatus || "to_send",
        notes: detailForm.notes || "",
        internalNotes: detailForm.internalNotes || "",
        updatedAt: serverTimestamp(),
      };

      if (datesChanged) {
        bookingUpdate.previousCheckIn = oldCheckIn;
        bookingUpdate.previousCheckOut = oldCheckOut;
        bookingUpdate.dateChangedAt = serverTimestamp();
        bookingUpdate.dateChangedBy = user?.email || "";

        await runTransaction(db, (tx) => rescheduleBooking({
          tx,
          bookingRef: doc(db, "bookings", selectedBooking.id),
          nightRef: (night) => doc(db, "nights", unitId + "_" + night),
          booking: selectedBooking,
          unitId,
          oldNights,
          newNights,
          bookingUpdate,
          formatDate,
          serverTimestamp,
        }));
      } else {
        await updateDoc(doc(db, "bookings", selectedBooking.id), bookingUpdate);
      }

      reportDetailMessage(datesChanged
        ? "Salvataggio riuscito. Arrivo: " + formatDate(newCheckIn) + " — Partenza: " + formatDate(newCheckOut) + "."
        : "Dettagli prenotazione salvati correttamente.");

      await addActivityLog(datesChanged ? "updated_booking_dates" : "updated_booking_details", selectedBooking, {
        paymentStatus: detailForm.paymentStatus || "unpaid",
        welcomateStatus: detailForm.welcomateStatus || "to_send",
        totalPrice: cleanMoneyValue(detailForm.totalPrice),
        depositAmount: cleanMoneyValue(detailForm.depositAmount),
        previousCheckIn: oldCheckIn,
        previousCheckOut: oldCheckOut,
        checkIn: newCheckIn,
        checkOut: newCheckOut,
        previousNights: oldNights.length,
        newNights: newNights.length,
        releasedNights,
        addedNights,
      });


    } catch (err) {
      console.error(err);
      reportDetailError("Errore durante il salvataggio dei dettagli: " + describeBookingError(err));
    } finally {
      setBookingDetailSaving(false);
    }
  }

  function getManualPaymentActionLabel(manualAction, paymentStatus) {
    if (manualAction?.includes("caparra")) return "Caparra incassata";
    if (manualAction?.includes("saldo")) return "Saldo pagato";
    if (paymentStatus === "deposit_paid") return "Caparra incassata";
    if (paymentStatus === "paid") return "Prenotazione saldata";
    if (paymentStatus === "unpaid") return "Pagamento azzerato / non pagato";
    return getPaymentLabel(paymentStatus);
  }

  function getManualPaymentSuggestedAmount(booking, paymentStatus) {
    const total = Number(booking?.totalPrice || 0);
    const deposit = Number(booking?.depositAmount || 0);
    const currentStatus = String(booking?.paymentStatus || "").toLowerCase();

    if (paymentStatus === "deposit_paid") {
      return deposit > 0 ? deposit : total;
    }

    if (paymentStatus === "paid") {
      if (currentStatus === "deposit_paid") {
        return Math.max(total - deposit, 0);
      }

      return total;
    }

    return 0;
  }

  function parseManualMoney(value) {
    const number = Number(String(value || "").replace(",", "."));
    return Number.isFinite(number) ? Math.round(number * 100) / 100 : NaN;
  }

  async function setManualPaymentStatus(booking, paymentStatus, manualAction) {
    clearMessages();

    if (!booking?.id) {
      setError("Seleziona una prenotazione valida.");
      return;
    }

    if (booking.status === "blocked" || booking.status === "cancelled") {
      setError("Non puoi aggiornare il pagamento manuale di un blocco o di una prenotazione annullata.");
      return;
    }

    const currentPaymentStatus = String(booking.paymentStatus || "unpaid").toLowerCase();
    const nextPaymentStatus = String(paymentStatus || "unpaid").toLowerCase();

    if (currentPaymentStatus === "paid" && nextPaymentStatus === "paid") {
      setError("Controllo anti-errore: questa prenotazione risulta già saldata.");
      return;
    }

    if (currentPaymentStatus === "paid" && nextPaymentStatus === "deposit_paid") {
      setError("Controllo anti-errore: questa prenotazione è già saldata, non puoi segnarla solo come caparra.");
      return;
    }

    if (currentPaymentStatus === "deposit_paid" && nextPaymentStatus === "deposit_paid") {
      setError("Controllo anti-errore: la caparra risulta già incassata.");
      return;
    }

    if (currentPaymentStatus === "unpaid" && nextPaymentStatus === "unpaid") {
      setError("Controllo anti-errore: questa prenotazione risulta già non pagata.");
      return;
    }

    const actionLabel = getManualPaymentActionLabel(manualAction, nextPaymentStatus);
    const suggestedAmount = getManualPaymentSuggestedAmount(booking, nextPaymentStatus);
    let manualPaymentMethod = "";
    let manualPaymentReference = "";
    let manualPaymentNote = "";
    let manualPaymentAmount = 0;

    if (["deposit_paid", "paid"].includes(nextPaymentStatus)) {
      const method = window.prompt(
        actionLabel +
          "\n\nMetodo pagamento obbligatorio.\nEsempi: contanti, POS, bonifico, Booking, Airbnb, Stripe manuale.",
        booking.manualPaymentMethod || ""
      );

      if (method === null) {
        setMessage("Aggiornamento pagamento interrotto.");
        return;
      }

      manualPaymentMethod = String(method || "").trim();

      if (manualPaymentMethod.length < 2) {
        setError("Pagamento non aggiornato: devi inserire il metodo di pagamento.");
        return;
      }

      const reference = window.prompt(
        actionLabel +
          "\n\nRiferimento pagamento obbligatorio.\nEsempi: ricevuta POS, CRO bonifico, numero operazione, incasso contanti del giorno.",
        booking.manualPaymentReference || ""
      );

      if (reference === null) {
        setMessage("Aggiornamento pagamento interrotto.");
        return;
      }

      manualPaymentReference = String(reference || "").trim();

      if (manualPaymentReference.length < 2) {
        setError("Pagamento non aggiornato: devi inserire un riferimento pagamento.");
        return;
      }

      const amountText = window.prompt(
        actionLabel +
          "\n\nImporto registrato:",
        suggestedAmount > 0 ? String(suggestedAmount).replace(".", ",") : ""
      );

      if (amountText === null) {
        setMessage("Aggiornamento pagamento interrotto.");
        return;
      }

      manualPaymentAmount = parseManualMoney(amountText);

      if (!Number.isFinite(manualPaymentAmount) || manualPaymentAmount <= 0) {
        setError("Pagamento non aggiornato: importo non valido.");
        return;
      }

      const note = window.prompt(
        actionLabel +
          "\n\nNota interna facoltativa:",
        booking.manualPaymentNote || ""
      );

      if (note === null) {
        setMessage("Aggiornamento pagamento interrotto.");
        return;
      }

      manualPaymentNote = String(note || "").trim();
    }

    if (nextPaymentStatus === "unpaid") {
      const reason = window.prompt(
        "Motivo obbligatorio per segnare questa prenotazione come NON pagata:\n\nEsempi: errore inserimento, pagamento stornato, link scaduto, incasso non confermato."
      );

      if (reason === null) {
        setMessage("Aggiornamento pagamento interrotto.");
        return;
      }

      manualPaymentNote = String(reason || "").trim();

      if (manualPaymentNote.length < 5) {
        setError("Pagamento non aggiornato: devi inserire un motivo chiaro, almeno 5 caratteri.");
        return;
      }

      manualPaymentMethod = "azzeramento manuale";
      manualPaymentReference = manualPaymentNote;
      manualPaymentAmount = 0;
    }

    const confirmed = window.confirm(
      "Confermi aggiornamento pagamento manuale?\n\n" +
        "Ospite: " +
        (booking.guestName || "-") +
        "\nAzione: " +
        actionLabel +
        "\nStato precedente: " +
        getPaymentLabel(currentPaymentStatus) +
        "\nNuovo stato: " +
        getPaymentLabel(nextPaymentStatus) +
        "\nMetodo: " +
        (manualPaymentMethod || "-") +
        "\nRiferimento: " +
        (manualPaymentReference || "-") +
        "\nImporto: " +
        formatEuro(manualPaymentAmount) +
        "\n\nIl movimento sarà salvato nel log attività."
    );

    if (!confirmed) {
      setMessage("Aggiornamento pagamento interrotto.");
      return;
    }

    try {
      await updateDoc(doc(db, "bookings", booking.id), {
        paymentStatus: nextPaymentStatus,
        manualPaymentAction: manualAction || "",
        manualPaymentActionLabel: actionLabel,
        manualPaymentPreviousStatus: currentPaymentStatus,
        manualPaymentMethod,
        manualPaymentReference,
        manualPaymentNote,
        manualPaymentAmount,
        manualPaymentUpdatedAt: serverTimestamp(),
        manualPaymentUpdatedBy: user?.email || "",
        updatedAt: serverTimestamp(),
      });

      setDetailForm((current) => ({
        ...current,
        paymentStatus: nextPaymentStatus,
      }));

      await addActivityLog("updated_manual_payment", booking, {
        manualAction,
        actionLabel,
        previousPaymentStatus: currentPaymentStatus,
        previousPaymentLabel: getPaymentLabel(currentPaymentStatus),
        paymentStatus: nextPaymentStatus,
        paymentLabel: getPaymentLabel(nextPaymentStatus),
        manualPaymentMethod,
        manualPaymentReference,
        manualPaymentNote,
        manualPaymentAmount,
        totalPrice: booking.totalPrice ?? null,
        depositAmount: booking.depositAmount ?? null,
        adminEmail: user?.email || "",
        source: "manual_admin",
      });

      setMessage(
        "Pagamento manuale aggiornato: " +
          getPaymentLabel(nextPaymentStatus) +
          " · " +
          manualPaymentMethod +
          " · " +
          formatEuro(manualPaymentAmount) +
          "."
      );
    } catch (err) {
      console.error(err);
      setError("Errore durante l'aggiornamento manuale del pagamento.");
    }
  }


  async function setPaymentStatus(booking, paymentStatus) {
    clearMessages();

    try {
      await updateDoc(doc(db, "bookings", booking.id), {
        paymentStatus,
        updatedAt: serverTimestamp(),
      });

      await addActivityLog("updated_payment_status", booking, {
        paymentStatus,
        paymentLabel: getPaymentLabel(paymentStatus),
      });

      setMessage(`Stato pagamento aggiornato: ${getPaymentLabel(paymentStatus)}.`);
    } catch (err) {
      console.error(err);
      setError("Errore durante l'aggiornamento del pagamento.");
    }
  }

  async function createStripePaymentLink(booking, paymentType = "deposit") {
    clearMessages();

    if (!booking?.id) {
      setError("Seleziona una prenotazione valida.");
      return;
    }

    if (booking.status === "blocked" || booking.status === "cancelled") {
      setError("Non puoi creare un pagamento per una prenotazione bloccata o annullata.");
      return;
    }

    const currentPaymentStatus = String(booking.paymentStatus || "").toLowerCase();
    const effectivePaymentType =
      currentPaymentStatus === "deposit_paid" && paymentType === "full"
        ? "balance"
        : paymentType;

    if (currentPaymentStatus === "paid") {
      setError("Questa prenotazione risulta già saldata.");
      return;
    }

    if (currentPaymentStatus === "deposit_paid" && effectivePaymentType === "deposit") {
      setError("La caparra risulta già pagata. Usa il pulsante saldo da pagare.");
      return;
    }

    try {
      const adminUser = auth.currentUser;

      if (!adminUser) {
        setError("Sessione admin scaduta. Esci e rientra in Admin.");
        return;
      }

      const adminToken = await getIdToken(adminUser, true);

      const response = await fetch("/api/create-payment-checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          bookingId: booking.id,
          paymentType: effectivePaymentType,
        }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.ok || !data.checkoutUrl) {
        setError(data?.message || "Non riesco a creare il link pagamento Stripe.");
        return;
      }

      const copied = await copyToClipboard(data.checkoutUrl);

      if (!copied) {
        setManualCopy({
          title: "Link pagamento Stripe",
          text: data.checkoutUrl,
        });
        setError("Link creato, ma il browser non ha permesso la copia automatica. Copialo dal riquadro.");
        return;
      }

      setManualCopy({
        title: "Link pagamento Stripe copiato",
        text: data.checkoutUrl,
      });

      await addActivityLog("created_stripe_link", booking, {
        paymentType: effectivePaymentType,
        amount: data.amount,
      });

      setMessage(
        `Link pagamento ${paymentType === "full" ? "saldo totale" : "caparra"} creato e copiato. Importo: ${formatEuro(data.amount)}.`
      );
    } catch (err) {
      console.error(err);
      setError("Errore tecnico durante la creazione del link pagamento Stripe.");
    }
  }

  async function setWelcomateStatus(booking, welcomateStatus) {
    clearMessages();

    try {
      const updateData = {
        welcomateStatus,
        updatedAt: serverTimestamp(),
      };

      if (welcomateStatus === "sent") {
        updateData.welcomateSentAt = serverTimestamp();
      }

      if (welcomateStatus === "completed") {
        updateData.welcomateCompletedAt = serverTimestamp();
      }

      await updateDoc(doc(db, "bookings", booking.id), updateData);

      await addActivityLog("updated_welcomate_status", booking, {
        welcomateStatus,
        welcomateLabel: getWelcomateLabel(welcomateStatus),
      });

      setMessage(`Check-in WelcoMate aggiornato: ${getWelcomateLabel(welcomateStatus)}.`);
    } catch (err) {
      console.error(err);
      setError("Errore durante l'aggiornamento dello stato WelcoMate.");
    }
  }

  async function copyWelcomateAndMarkSent(booking) {
    clearMessages();

    const text = buildWelcomateText(booking, settings);

    try {
      const copied = await copyToClipboard(text);

      if (!copied) {
        setManualCopy({
          title: "Testo WelcoMate pronto da copiare",
          text,
        });
        setError(
          "Il browser non ha permesso la copia automatica. Ti ho aperto il testo qui sotto: selezionalo e copialo manualmente."
        );
        return;
      }

      await updateDoc(doc(db, "bookings", booking.id), {
        welcomateStatus: "sent",
        welcomateSentAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await addActivityLog("copied_welcomate_text", booking, {
        welcomateStatus: "sent",
      });

      setMessage("Testo WelcoMate copiato negli appunti e stato segnato come inviato.");
    } catch (err) {
      console.error(err);
      setManualCopy({
        title: "Testo WelcoMate pronto da copiare",
        text,
      });
      setError(
        "Non riesco ad aggiornare automaticamente WelcoMate. Copia il testo qui sotto e riprova a segnare lo stato come Inviato."
      );
    }
  }

  function prepareNewUnit() {
    clearMessages();

    const usedIds = new Set(units.map((unit) => unit.id));
    let index = units.length + 1;
    let nextId = `lunarossa${index}`;

    while (usedIds.has(nextId)) {
      index += 1;
      nextId = `lunarossa${index}`;
    }

    setUnitForm(
      createUnitForm({
        ...DEFAULT_UNIT,
        id: nextId,
        name: `Lunarossa ${index}`,
        publicName: `Gelone Lungomare - Lunarossa ${index}`,
        description: "Nuova unità da completare",
        cin: "",
        cir: "",
        active: false,
        publicVisible: false,
        welcomateEnabled: false,
        bookingUrl: "",
        airbnbUrl: "",
        icalPath: `/api/ical/${nextId}`,
        sortOrder: index,
        photos: [],
      })
    );

    setMessage("Scheda nuova unità pronta. Completa i dati e premi Salva unità.");
  }

  async function saveUnit(event) {
    event.preventDefault();
    clearMessages();

    const id = sanitizeUnitId(unitForm.id);

    if (!id) {
      setError("Inserisci un ID tecnico valido, per esempio lunarossa2.");
      return;
    }

    if (!unitForm.name.trim()) {
      setError("Inserisci il nome dell'unità.");
      return;
    }

    try {
      const normalized = normalizeUnit({
        ...unitForm,
        id,
        maxGuests: Number(unitForm.maxGuests || 1),
        bedrooms: Number(unitForm.bedrooms || 0),
        bathrooms: Number(unitForm.bathrooms || 0),
        sortOrder: Number(unitForm.sortOrder || 999),
        hasKitchen: Boolean(unitForm.hasKitchen),
        active: Boolean(unitForm.active),
        publicVisible: Boolean(unitForm.publicVisible),
        welcomateEnabled: Boolean(unitForm.welcomateEnabled),
        icalPath: unitForm.icalPath || `/api/ical/${id}`,
        photos: Array.isArray(unitForm.photos) ? unitForm.photos : [],
      });

      const nextUnits = [
        ...units.filter((unit) => unit.id !== id),
        normalized,
      ].sort((a, b) => {
        if ((a.sortOrder || 999) === (b.sortOrder || 999)) {
          return a.name.localeCompare(b.name);
        }
        return (a.sortOrder || 999) - (b.sortOrder || 999);
      });

      await setDoc(
        doc(db, "settings", "units"),
        {
          items: nextUnits,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      setSelectedUnitId(id);
      setMessage("Unità salvata. Lunarossa 1 resta invariata e le future unità avranno calendari separati.");
    } catch (err) {
      console.error(err);
      setError("Errore durante il salvataggio dell'unità.");
    }
  }

  function normalizePhotoList(photos = []) {
    const list = Array.isArray(photos) ? photos : [];
    const hasCover = list.some((photo) => photo.cover);

    return list
      .filter((photo) => photo?.url)
      .map((photo, index) => ({
        id: String(photo.id || photo.assetId || photo.publicId || photo.path || `photo-${index + 1}`),
        url: String(photo.url || "").trim(),
        secureUrl: String(photo.secureUrl || photo.url || "").trim(),
        path: String(photo.path || "").trim(),
        publicId: String(photo.publicId || "").trim(),
        assetId: String(photo.assetId || "").trim(),
        source: String(photo.source || (photo.publicId ? "cloudinary" : "external")).trim(),
        name: String(photo.name || photo.displayName || `Foto ${index + 1}`).trim(),
        displayName: String(photo.displayName || photo.name || `Foto ${index + 1}`).trim(),
        caption: String(photo.caption || "").trim(),
        room: String(photo.room || "").trim(),
        width: Number(photo.width || 0),
        height: Number(photo.height || 0),
        format: String(photo.format || "").trim(),
        bytes: Number(photo.bytes || 0),
        cover: hasCover ? Boolean(photo.cover) : index === 0,
        order: index + 1,
        uploadedAt: photo.uploadedAt || "",
      }));
  }

  function setUnitPhotos(nextPhotos) {
    setUnitForm((current) => ({
      ...current,
      photos: normalizePhotoList(nextPhotos),
    }));
  }

  function buildUnitFromForm(id, photosOverride) {
    return normalizeUnit({
      ...unitForm,
      id,
      maxGuests: Number(unitForm.maxGuests || 1),
      bedrooms: Number(unitForm.bedrooms || 0),
      bathrooms: Number(unitForm.bathrooms || 0),
      sortOrder: Number(unitForm.sortOrder || 999),
      hasKitchen: Boolean(unitForm.hasKitchen),
      active: Boolean(unitForm.active),
      publicVisible: Boolean(unitForm.publicVisible),
      welcomateEnabled: Boolean(unitForm.welcomateEnabled),
      icalPath: unitForm.icalPath || `/api/ical/${id}`,
      photos: normalizePhotoList(photosOverride ?? unitForm.photos ?? []),
    });
  }

  function sortUnitList(list) {
    return [...list].sort((a, b) => {
      if ((a.sortOrder || 999) === (b.sortOrder || 999)) {
        return a.name.localeCompare(b.name);
      }
      return (a.sortOrder || 999) - (b.sortOrder || 999);
    });
  }

  async function persistUnitPhotos(id, nextPhotos, successMessage) {
    const normalizedUnit = buildUnitFromForm(id, nextPhotos);
    const nextUnits = sortUnitList([
      ...units.filter((unit) => unit.id !== id),
      normalizedUnit,
    ]);

    await setDoc(
      doc(db, "settings", "units"),
      {
        items: nextUnits,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    setUnits(nextUnits);
    setSelectedUnitId(id);
    setUnitForm(createUnitForm(normalizedUnit));
    setMessage(successMessage || "Foto salvate. La galleria dell'unità è aggiornata.");
  }

  async function handleCloudinaryPhotoUpload() {
    clearMessages();

    const id = sanitizeUnitId(unitForm.id || selectedUnitId);
    if (!id) {
      setError("Prima inserisci un ID tecnico valido per l'unità.");
      return;
    }

    if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_UPLOAD_PRESET) {
      setError("Cloudinary non è configurato. Controlla cloud name e upload preset.");
      return;
    }

    try {
      setPhotoUploading(true);
      const cloudinary = await loadCloudinaryWidgetScript();
      const existingPhotos = normalizePhotoList(unitForm.photos || []);
      const uploadedPhotos = [];
      let persisted = false;

      const persistUploadedPhotos = async () => {
        if (persisted || uploadedPhotos.length === 0) return;
        persisted = true;

        const nextPhotos = normalizePhotoList([...existingPhotos, ...uploadedPhotos]);
        setUnitPhotos(nextPhotos);
        await persistUnitPhotos(
          id,
          nextPhotos,
          `${uploadedPhotos.length} foto caricata/e con Cloudinary e salvata/e nella scheda unità.`
        );
      };

      const widget = cloudinary.createUploadWidget(
        {
          cloudName: CLOUDINARY_CLOUD_NAME,
          uploadPreset: CLOUDINARY_UPLOAD_PRESET,
          sources: ["local", "camera", "url"],
          multiple: true,
          maxFiles: 30,
          maxImageFileSize: 12000000,
          clientAllowedFormats: ["jpg", "jpeg", "png", "webp", "heic", "heif"],
          tags: ["gelone", "unita", id],
          context: {
            unit_id: id,
            unit_name: unitForm.name || id,
          },
          showAdvancedOptions: false,
          cropping: false,
          folder: `gelone/units/${id}`,
          styles: {
            palette: {
              window: "#fffaf1",
              sourceBg: "#faf6ee",
              windowBorder: "#d7c49f",
              tabIcon: "#9b6b25",
              inactiveTabIcon: "#8d8375",
              menuIcons: "#0a1d35",
              link: "#9b6b25",
              action: "#0a1d35",
              inProgress: "#9b6b25",
              complete: "#1f7a4d",
              error: "#b3261e",
              textDark: "#0a1d35",
              textLight: "#ffffff",
            },
          },
        },
        async (uploadError, result) => {
          if (uploadError) {
            console.error(uploadError);
            setError("Cloudinary non ha completato il caricamento. Riprova o controlla il preset gelone_units.");
            setPhotoUploading(false);
            return;
          }

          if (result?.event === "success" && result.info?.secure_url) {
            const info = result.info;
            uploadedPhotos.push({
              id: String(info.asset_id || info.public_id || info.secure_url),
              assetId: String(info.asset_id || ""),
              publicId: String(info.public_id || ""),
              url: String(info.secure_url || info.url || ""),
              secureUrl: String(info.secure_url || info.url || ""),
              name: String(info.original_filename || info.display_name || `Foto ${existingPhotos.length + uploadedPhotos.length + 1}`),
              displayName: String(info.display_name || info.original_filename || ""),
              source: "cloudinary",
              cover: existingPhotos.length === 0 && uploadedPhotos.length === 1,
              order: existingPhotos.length + uploadedPhotos.length,
              uploadedAt: info.created_at || new Date().toISOString(),
              width: Number(info.width || 0),
              height: Number(info.height || 0),
              format: String(info.format || ""),
              bytes: Number(info.bytes || 0),
            });
          }

          if (result?.event === "queues-end") {
            try {
              await persistUploadedPhotos();
            } catch (persistError) {
              console.error(persistError);
              setError("Foto caricate su Cloudinary, ma non riesco a salvarle nella scheda unità. Riprova.");
            } finally {
              setPhotoUploading(false);
            }
          }

          if (["abort", "close"].includes(result?.event) && uploadedPhotos.length === 0) {
            setPhotoUploading(false);
          }
        }
      );

      widget.open();
    } catch (err) {
      console.error(err);
      setPhotoUploading(false);
      setError("Non riesco ad aprire il caricatore Cloudinary. Controlla connessione, preset e browser.");
    }
  }

  async function removeUnitPhoto(photo) {
    clearMessages();

    const id = sanitizeUnitId(unitForm.id || selectedUnitId);
    const nextPhotos = normalizePhotoList(
      (unitForm.photos || []).filter((item) => item.id !== photo.id && item.path !== photo.path)
    );

    setUnitPhotos(nextPhotos);

    try {
      await persistUnitPhotos(id, nextPhotos, "Foto rimossa e galleria salvata.");
    } catch (err) {
      console.error(err);
      setError("Foto rimossa dalla schermata, ma non riesco a salvare la modifica. Riprova con Salva unità.");
    }
  }

  async function setPhotoAsCover(photo) {
    const id = sanitizeUnitId(unitForm.id || selectedUnitId);
    const nextPhotos = normalizePhotoList(
      (unitForm.photos || []).map((item) => ({
        ...item,
        cover: item.id === photo.id,
      }))
    );

    setUnitPhotos(nextPhotos);

    try {
      await persistUnitPhotos(id, nextPhotos, "Copertina aggiornata e salvata.");
    } catch (err) {
      console.error(err);
      setError("Copertina aggiornata dalla schermata, ma non riesco a salvare la modifica. Riprova con Salva unità.");
    }
  }

  async function movePhoto(photo, direction) {
    const currentPhotos = normalizePhotoList(unitForm.photos || []);
    const currentIndex = currentPhotos.findIndex((item) => item.id === photo.id);
    const nextIndex = currentIndex + direction;

    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= currentPhotos.length) return;

    const nextPhotos = [...currentPhotos];
    [nextPhotos[currentIndex], nextPhotos[nextIndex]] = [nextPhotos[nextIndex], nextPhotos[currentIndex]];

    const normalizedPhotos = normalizePhotoList(nextPhotos);
    setUnitPhotos(normalizedPhotos);

    try {
      await persistUnitPhotos(sanitizeUnitId(unitForm.id || selectedUnitId), normalizedPhotos, "Ordine foto aggiornato e salvato.");
    } catch (err) {
      console.error(err);
      setError("Ordine foto aggiornato dalla schermata, ma non riesco a salvare la modifica. Riprova con Salva unità.");
    }
  }

  async function copyText(text, successMessage) {
    clearMessages();

    try {
      const copied = await copyToClipboard(text);

      if (!copied) {
        setManualCopy({
          title: "Testo pronto da copiare",
          text: String(text || ""),
        });
        setError(
          "Il browser non ha permesso la copia automatica. Ti ho aperto il testo qui sotto: selezionalo e copialo manualmente."
        );
        return;
      }

      setMessage(successMessage);
    } catch (err) {
      console.error(err);
      setManualCopy({
        title: "Testo pronto da copiare",
        text: String(text || ""),
      });
      setError("Non riesco a copiare automaticamente. Copia manualmente il testo qui sotto.");
    }
  }

  if (!authReady) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#faf6ee] text-[#0a1d35]">
        Caricamento...
      </main>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  if (!isAdmin) {
    return (
      <main className="min-h-screen bg-[#faf6ee] px-5 py-10 text-[#0a1d35]">
        <div className="mx-auto max-w-xl rounded-[2rem] border border-red-200 bg-red-50 p-8 text-red-900">
          <h1 className="font-serif text-3xl">Accesso non autorizzato</h1>
          <p className="mt-3">
            L'email collegata non è autorizzata come amministratore.
          </p>
          <button
            onClick={() => signOut(auth)}
            className="mt-5 rounded-full bg-red-900 px-6 py-3 font-bold text-white"
          >
            Esci
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#faf6ee] text-[#0a1d35]">
      <header className="sticky top-0 z-40 border-b border-[#e4d8c2] bg-[#faf6ee]/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-5 py-4 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
              Mini PMS Firebase
            </p>
            <h1 className="font-serif text-3xl">Gelone Lungomare</h1>
            <p className="text-sm text-[#555]">
              Admin: {user.email} · Unità: {selectedUnit.name}
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <select
              value={selectedUnitId}
              onChange={(event) => setSelectedUnitId(event.target.value)}
              className="rounded-full border border-[#d7c49f] bg-white px-5 py-3 font-semibold text-[#0a1d35]"
            >
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name}
                </option>
              ))}
            </select>

            <a
              href="/"
              className="rounded-full border border-[#0a1d35] bg-white px-5 py-3 font-semibold text-[#0a1d35]"
            >
              Sito pubblico
            </a>
            <button
              onClick={() => signOut(auth)}
              className="inline-flex items-center gap-2 rounded-full bg-[#0a1d35] px-5 py-3 font-bold text-white"
            >
              <LogOut size={18} />
              Esci
            </button>
          </div>
        </div>
      </header>

      <section className="mx-auto max-w-7xl px-5 py-8">
        <div className="grid gap-4 md:grid-cols-7">
          <StatCard title="Attive" value={stats.active} icon={CalendarDays} />
          <StatCard title="Confermate" value={stats.confirmed} icon={ShieldCheck} />
          <StatCard title="Richieste" value={stats.pending} icon={RefreshCcw} />
          <StatCard title="Blocchi" value={stats.blocked} icon={Lock} />
          <StatCard title="Pagate" value={stats.paid} icon={CreditCard} />
          <StatCard
            title="WelcoMate"
            value={stats.welcomateToCheck}
            icon={MessageCircle}
            subtitle="Da controllare"
          />
          <StatCard
            title="Pulizie"
            value={preparationStats.notReadyRows.length}
            icon={Wifi}
            subtitle="Da fare"
          />
        </div>

        <div className="mt-8 flex flex-wrap gap-3">
                    <TabButton active={activeTab === "dashboard"} onClick={() => setActiveTab("dashboard")}>
            Dashboard
          </TabButton>
          <TabButton active={activeTab === "structure"} onClick={() => setActiveTab("structure")}>
            Totale struttura
          </TabButton>
          <TabButton active={activeTab === "availability"} onClick={() => setActiveTab("availability")}>
            Calendario disponibilità
          </TabButton>
<TabButton active={activeTab === "calendar"} onClick={() => setActiveTab("calendar")}>
            Prenotazioni
          </TabButton>
          <TabButton active={activeTab === "new"} onClick={() => setActiveTab("new")}>
            Nuova prenotazione
          </TabButton>
          <TabButton active={activeTab === "economy"} onClick={() => setActiveTab("economy")}>
            Economia
          </TabButton>
          <TabButton active={activeTab === "checks"} onClick={() => setActiveTab("checks")}>
            Controlli
          </TabButton>
          <TabButton active={activeTab === "backup"} onClick={() => setActiveTab("backup")}>
            Backup
          </TabButton>
          <TabButton active={activeTab === "checkin"} onClick={() => setActiveTab("checkin")}>
            Check-in
          </TabButton>
          <TabButton active={activeTab === "preparation"} onClick={() => openBookingFromDashboard(preparationStats.notReadyRows[0], "preparation")}>
            Pulizie
          </TabButton>
          <TabButton active={activeTab === "quality"} onClick={() => setActiveTab("quality")}>
            Qualità dati
          </TabButton>
          <TabButton active={activeTab === "internal"} onClick={() => setActiveTab("internal")}>
            Registro operativo
          </TabButton>
          <TabButton active={activeTab === "block"} onClick={() => setActiveTab("block")}>
            Blocca date
          </TabButton>
          <TabButton active={activeTab === "units"} onClick={() => setActiveTab("units")}>
            Unità alloggiative
          </TabButton>
          <TabButton active={activeTab === "settings"} onClick={() => setActiveTab("settings")}>
            Impostazioni
          </TabButton>
          <TabButton active={activeTab === "maintenance"} onClick={() => setActiveTab("maintenance")}>
            Manutenzione
          </TabButton>
          <TabButton active={activeTab === "logs"} onClick={() => setActiveTab("logs")}>
            Log attività
          </TabButton>
          <TabButton active={activeTab === "visits"} onClick={() => setActiveTab("visits")}>
            Visite sito
          </TabButton>
        </div>

        {/* Persistent feedback remains visible near the action, regardless of scroll position. */}
        {(message || error) && (
          <div className="pms-feedback-stack" aria-label="Esito operazioni">
            {error && (
              <div className="pms-feedback pms-feedback-error">
                <div role="alert" className="min-w-0 flex-1">
                  <p className="font-bold">Attenzione</p>
                  <p>{error}</p>
                </div>
                <button type="button" className="pms-feedback-close" aria-label="Chiudi avviso" onClick={() => setError("")}>×</button>
              </div>
            )}
            {message && (
              <div className="pms-feedback pms-feedback-message">
                <div role="status" aria-live="polite" className="min-w-0 flex-1">
                  <p className="font-bold">Esito operazione</p>
                  <p>{message}</p>
                </div>
                <button type="button" className="pms-feedback-close" aria-label="Chiudi messaggio" onClick={() => setMessage("")}>×</button>
              </div>
            )}
          </div>
        )}

        {manualCopy.text && (
          <div className="mt-6 rounded-[2rem] border border-[#e4d8c2] bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                  Copia manuale
                </p>
                <h3 className="mt-1 font-serif text-2xl">{manualCopy.title}</h3>
                <p className="mt-2 text-sm text-[#555]">
                  Se il telefono o il browser bloccano gli appunti, seleziona il testo e copialo manualmente.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManualCopy({ title: "", text: "" })}
                className="rounded-full border border-[#0a1d35] px-5 py-3 font-bold"
              >
                Chiudi
              </button>
            </div>
            <textarea
              readOnly
              value={manualCopy.text}
              onFocus={(event) => event.target.select()}
              className="mt-4 min-h-56 w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4 text-sm leading-6"
            />
          </div>
        )}

        {activeTab === "structure" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Tutti gli alloggi
              </p>
              <h2 className="mt-2 font-serif text-3xl">Panoramica totale struttura</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Qui vedi il totale di tutti gli alloggi interni: ricavi, incassato, costi pulizie,
                utile netto e pulizie ancora da completare.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-6">
                <StatCard title="Attive" value={structureStats.active} icon={CalendarDays} subtitle="Tutti gli alloggi" />
                <StatCard title="Confermate" value={structureStats.confirmed} icon={ShieldCheck} subtitle="Soggiorni futuri" />
                <StatCard title="Ricavi" value={formatEuro(structureStats.revenue)} icon={CreditCard} subtitle="Prenotazioni confermate" />
                <StatCard title="Incassato" value={formatEuro(structureStats.collected)} icon={CreditCard} subtitle="Pagamenti registrati" />
                <StatCard title="Pulizie" value={formatEuro(structureStats.cleaningCostTotal)} icon={Wifi} subtitle="Costi registrati" />
                <StatCard title="Utile netto" value={formatEuro(structureStats.netRevenue)} icon={ShieldCheck} subtitle="Ricavi meno pulizie" />
              </div>

              <div className="mt-8 grid gap-6 lg:grid-cols-2">
                <div className="rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                    Riepilogo per alloggio
                  </p>
                  <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                    Andamento unità
                  </h3>

                  <div className="mt-5 overflow-x-auto">
                    <table className="w-full min-w-[760px] border-collapse text-left">
                      <thead>
                        <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                          <th className="py-3">Alloggio</th>
                          <th className="py-3">Attive</th>
                          <th className="py-3">Ricavi</th>
                          <th className="py-3">Pulizie</th>
                          <th className="py-3">Netto</th>
                          <th className="py-3">Da pulire</th>
                          <th className="py-3 pl-6 whitespace-nowrap">Azioni</th>
                        </tr>
                      </thead>

                      <tbody>
                        {structureStats.unitRows.length === 0 && (
                          <tr>
                            <td colSpan="7" className="py-8 text-center text-[#555]">
                              Nessun dato economico globale registrato.
                            </td>
                          </tr>
                        )}

                        {structureStats.unitRows.map((unit) => (
                          <tr key={unit.id} className="border-b border-[#f0e6d5] align-top">
                            <td className="py-4 font-semibold">{unit.name}</td>
                            <td className="py-4">{unit.active}</td>
                            <td className="py-4">{formatEuro(unit.revenue)}</td>
                            <td className="py-4">{formatEuro(unit.cleaningCost)}</td>
                            <td className="py-4 font-bold text-[#0a1d35]">{formatEuro(unit.netRevenue)}</td>
                            <td className="py-4">{unit.cleaningTodo}</td>
                            <td className="py-4">
                              <SmallButton
                                onClick={() => {
                                  setSelectedUnitId(unit.id);
                                  setActiveTab("dashboard");
                                }}
                                className="bg-[#0a1d35] text-white"
                              >
                                Apri
                              </SmallButton>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                    Pulizie globali
                  </p>
                  <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                    Da completare: {structureStats.cleaningTodo}
                  </h3>

                  <div className="mt-5 space-y-3">
                    {structureStats.cleaningRows.length === 0 && (
                      <div className="rounded-2xl border border-green-200 bg-green-50 p-4 text-green-900">
                        Nessuna pulizia aperta su tutti gli alloggi.
                      </div>
                    )}

                    {structureStats.cleaningRows.slice(0, 10).map((booking) => (
                      <div key={booking.id} className="rounded-2xl border border-[#e4d8c2] bg-white p-4">
                        <div className="font-bold text-[#0a1d35]">
                          {formatDate(booking.checkOut)} · {booking.unitName}
                        </div>
                        <div className="mt-1 text-sm text-[#555]">
                          {booking.guestName || "Ospite"} · {getPreparationLabel(booking.preparationStatus)}
                        </div>
                        <div className="mt-3">
                          <SmallButton
                            onClick={() => {
                              setSelectedUnitId(booking.unitId || UNIT_ID);
                              setActiveTab("preparation");
                            }}
                            className="bg-[#0a1d35] text-white"
                          >
                            Vai a pulizie
                          </SmallButton>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}



        {activeTab === "availability" && (
          <section className="mt-8 space-y-6">
            {(!calendarLoaded.units || !calendarLoaded.bookings) && (
              <div role="alert" className="rounded-2xl border border-red-400 bg-red-50 p-5 font-bold text-red-900">
                Calendario non ancora verificato con Firebase. Le disponibilità non vengono mostrate finché non sono stati caricati alloggi e prenotazioni. Se il messaggio rimane, controlla accesso e connessione.
              </div>
            )}
            <div className="overflow-hidden rounded-[2.2rem] border border-[#d8c7a6] bg-white shadow-xl shadow-[#0a1d35]/5">
              <div className="bg-gradient-to-r from-[#0a1d35] via-[#12345a] to-[#9b6b25] p-6 text-white">
                <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
                  <div>
                    <p className="text-xs uppercase tracking-[0.35em] text-[#f6d899]">
                      Planning multi-alloggio
                    </p>
                    <h2 className="mt-3 font-serif text-4xl">
                      Calendario disponibilità
                    </h2>
                    <p className="mt-3 max-w-3xl leading-7 text-white/80">
                      Vista professionale di disponibilità, occupazioni, richieste e blocchi.
                      Clicca una cella libera per aprire direttamente la nuova prenotazione. Usa Blocca date per un blocco. Tutti gli alloggi sono disponibili anche nelle azioni rapide qui sotto.
                    </p>
                  </div>

                  <div className="rounded-[1.4rem] border border-white/20 bg-white/10 p-4 backdrop-blur">
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          const base = parseDateAsUTC((availabilityCalendar.month || getToday().slice(0, 7)) + "-01");
                          base.setUTCMonth(base.getUTCMonth() - 1);
                          const nextMonth = base.toISOString().slice(0, 7);
                          setAvailabilityMonth(nextMonth);
                          setAvailabilitySelectedDate(nextMonth + "-01");
                        }}
                        className="rounded-full border border-white/30 px-4 py-3 font-bold text-white transition hover:bg-white hover:text-[#0a1d35]"
                      >
                        ←
                      </button>

                      <input
                        type="month"
                        value={availabilityCalendar.month}
                        onChange={(event) => {
                          const nextMonth = event.target.value || getToday().slice(0, 7);
                          setAvailabilityMonth(nextMonth);
                          setAvailabilitySelectedDate(nextMonth + "-01");
                        }}
                        className="rounded-full border border-white/30 bg-white px-5 py-3 font-bold text-[#0a1d35]"
                      />

                      <button
                        type="button"
                        onClick={() => {
                          const base = parseDateAsUTC((availabilityCalendar.month || getToday().slice(0, 7)) + "-01");
                          base.setUTCMonth(base.getUTCMonth() + 1);
                          const nextMonth = base.toISOString().slice(0, 7);
                          setAvailabilityMonth(nextMonth);
                          setAvailabilitySelectedDate(nextMonth + "-01");
                        }}
                        className="rounded-full border border-white/30 px-4 py-3 font-bold text-white transition hover:bg-white hover:text-[#0a1d35]"
                      >
                        →
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const today = getToday();
                          setAvailabilityMonth(today.slice(0, 7));
                          setAvailabilitySelectedDate(today);
                        }}
                        className="rounded-full bg-[#f6d899] px-5 py-3 font-bold text-[#0a1d35] transition hover:bg-white"
                      >
                        Oggi
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="border-b border-[#eadcc2] bg-[#faf6ee] p-5">
                <div className="grid gap-4 md:grid-cols-5">
                  <StatCard title="Liberi" value={availabilityCalendar.stats.freeSlots} icon={ShieldCheck} subtitle="Notti/alloggi" />
                  <StatCard title="Occupati" value={availabilityCalendar.stats.occupiedSlots} icon={CalendarDays} subtitle="Notti vendute" />
                  <StatCard title="Richieste" value={availabilityCalendar.stats.requestSlots} icon={RefreshCcw} subtitle="Da confermare" />
                  <StatCard title="Blocchi" value={availabilityCalendar.stats.blockedSlots} icon={Lock} subtitle="Non vendibili" />
                  <StatCard title="Alloggi" value={availabilityCalendar.units.length} icon={Building2} subtitle="Nel planning" />
                  <StatCard title="Da verificare" value={availabilityCalendar.stats.reviewSlots} icon={Search} subtitle="Notti con anomalie o dati non pronti" />
                </div>

                {!availabilityCalendar.stats.ready && <p role="status" className="mt-3 rounded-xl bg-amber-50 p-3 text-amber-900">In attesa di verifica delle notti registrate. Le azioni sui giorni liberi sono sospese.</p>}
                <div className="mt-5 flex flex-wrap items-center gap-3 text-xs font-bold">
                  <span className="rounded-full border border-green-200 bg-green-50 px-4 py-2 text-green-900">
                    Libero
                  </span>
                  <span className="rounded-full border border-red-200 bg-red-50 px-4 py-2 text-red-900">
                    Occupato / confermato
                  </span>
                  <span className="rounded-full border border-amber-300 bg-amber-50 px-4 py-2 text-amber-900">
                    Richiesta da confermare
                  </span>
                  <span className="rounded-full border border-slate-300 bg-slate-100 px-4 py-2 text-slate-900">
                    Blocco manuale
                  </span>
                  <span className="rounded-full border border-[#d7c49f] bg-white px-4 py-2 text-[#0a1d35]">
                    Riga evidenziata = giorno selezionato
                  </span>
                </div>
              </div>

              <div className="p-5">
                {/* Su iPhone il planning presenta le schede verticali degli alloggi invece della tabella. */}
                <div id="planner-quick-actions" className="mb-4 scroll-mt-32 rounded-2xl border border-[#d8c7a6] bg-[#faf6ee] p-4">
                  <p className="font-bold">Tutti gli alloggi per giorno</p>
                  <p className="mt-1 text-sm text-[#555]">Incluse le unità in bozza, chiaramente contrassegnate.</p>
                  <div className="mt-3 flex items-center gap-2">
                    <button type="button" aria-label="Giorno precedente"
                      onClick={() => {
                        const d = parseDateAsUTC(availabilityCalendar.selectedDate);
                        d.setUTCDate(d.getUTCDate() - 1);
                        const next = d.toISOString().slice(0, 10);
                        setAvailabilitySelectedDate(next);
                        setAvailabilityMonth(next.slice(0, 7));
                      }}
                      className="rounded-xl border border-[#d8c7a6] bg-white px-3 py-3 font-bold">←</button>
                    <input type="date" aria-label="Data del planning" value={availabilityCalendar.selectedDate}
                      onChange={(event) => {
                        if (!event.target.value) return;
                        setAvailabilitySelectedDate(event.target.value);
                        setAvailabilityMonth(event.target.value.slice(0, 7));
                      }}
                      className="min-w-0 flex-1 rounded-xl border border-[#d8c7a6] bg-white px-2 py-3" />
                    <button type="button" aria-label="Giorno successivo"
                      onClick={() => {
                        const d = parseDateAsUTC(availabilityCalendar.selectedDate);
                        d.setUTCDate(d.getUTCDate() + 1);
                        const next = d.toISOString().slice(0, 10);
                        setAvailabilitySelectedDate(next);
                        setAvailabilityMonth(next.slice(0, 7));
                      }}
                      className="rounded-xl border border-[#d8c7a6] bg-white px-3 py-3 font-bold">→</button>
                  </div>
                  <p className="mt-3 text-sm font-bold">{availabilityCalendar.units.length} alloggi registrati · azioni per il {formatDate(availabilityCalendar.selectedDate)}</p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                    {availabilityCalendar.selectedRows.map(row => (
                      <div key={row.unit.id} className={"min-w-0 rounded-xl border p-3 " + row.className}>
                        <p className="font-bold break-words">{row.unit.name || row.unit.displayName}</p>
                        {row.unit.displayName !== row.unit.name && <p className="text-xs">{row.unit.displayName}</p>}
                        <p className="mt-1 text-sm">{row.unit.active === false ? "Non attivo / bozza" : row.label}</p>
                        {row.kind === "free" && row.unit.active !== false ? <div className="mt-2 flex flex-wrap gap-2">
                          <SmallButton onClick={() => preparePlanningAction(row.unit,availabilityCalendar.selectedDate,"new")} className="bg-[#0a1d35] text-white">Nuova prenotazione</SmallButton>
                          <SmallButton onClick={() => preparePlanningAction(row.unit,availabilityCalendar.selectedDate,"block")} className="bg-[#9b6b25] text-white">Blocca date</SmallButton>
                        </div> : row.kind === "booking" ? <div className="mt-2"><SmallButton onClick={() => openPlanningBooking(row.booking,row.unit)} className="bg-[#0a1d35] text-white">Apri dettagli</SmallButton></div> :
                          row.kind === "conflict" ? <p className="mt-2 text-xs">Controlla il disallineamento prima di prenotare.</p> :
                          row.kind === "unknown" ? <p className="mt-2 text-xs">In attesa di verifica Firebase.</p> : null}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="pms-planning-desktop hidden min-w-0 max-w-full rounded-[1.8rem] border border-[#d8c7a6] bg-white md:block">
                  <p className="px-3 py-2 text-xs text-[#555]">Scorri orizzontalmente se necessario: tutti gli alloggi sono elencati anche nelle azioni rapide sopra.</p>
                  <div className="pms-planning-scroll max-h-[640px] overflow-auto" tabIndex={0} aria-label="Calendario di tutti gli alloggi">
                    <table className="pms-planning-table w-full border-separate border-spacing-0 text-left text-sm" style={{minWidth: 105 + availabilityCalendar.units.length * 140}}>
                      <thead>
                        <tr className="sticky top-0 z-20 bg-[#0a1d35] text-white shadow">
                          <th className="sticky left-0 z-30 w-36 bg-[#0a1d35] px-4 py-4">
                            Data
                          </th>

                          {availabilityCalendar.units.map((unit) => (
                            <th key={unit.id} className="min-w-[140px] px-2 py-3">
                              <div className="flex items-center gap-2">
                                <Building2 size={16} className="text-[#f6d899]" />
                                <span className="font-bold break-words">{unit.name || unit.displayName}{unit.active === false ? " (BOZZA)" : ""}</span>
                              </div>
                            </th>
                          ))}
                        </tr>
                      </thead>

                      <tbody>
                        {availabilityCalendar.rows.map((row) => {
                          const dayLabel = formatDate(row.date);
                          const allFree = row.freeCount === availabilityCalendar.units.length;

                          return (
                            <tr
                              key={row.date}
                              className={
                                "border-b border-[#f0e6d5] " +
                                (!row.inMonth ? "opacity-40 " : "") +
                                (row.isSelected ? "bg-[#fff2ce]" : allFree ? "bg-green-50/30" : "bg-white")
                              }
                            >
                              <td className="sticky left-0 z-10 border-r border-[#eadcc2] bg-inherit px-4 py-3 align-top">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAvailabilitySelectedDate(row.date);
                                    setAvailabilityMonth(row.date.slice(0, 7));
                                    scrollToBookingSection("planner-quick-actions");
                                  }}
                                  className={
                                    "w-full rounded-2xl px-3 py-3 text-left transition " +
                                    (row.isSelected
                                      ? "bg-[#0a1d35] text-white shadow"
                                      : "bg-white text-[#0a1d35] hover:bg-[#faf6ee]")
                                  }
                                >
                                  <div className="text-base font-black">{row.label}</div>
                                  <div className="mt-1 text-xs font-semibold opacity-75">
                                    {dayLabel}
                                  </div>
                                  {row.isToday && (
                                    <div className="mt-2 inline-flex rounded-full bg-[#f6d899] px-2 py-1 text-[10px] font-black text-[#0a1d35]">
                                      OGGI
                                    </div>
                                  )}
                                </button>
                              </td>

                              {row.cells.map((cell) => {
                                const booking = cell.booking;
                                const isStart = booking && String(booking.checkIn || "") === row.date;
                                const isEndPreview = booking && String(booking.checkOut || "") === row.date;
                                const guest = booking?.guestName || booking?.notes || "Prenotazione";
                                const price = Number(booking?.totalPrice || 0);
                                const sourceLabel = booking ? getSourceLabel(booking.source) : "";

                                return (
                                  <td key={cell.unit.id} className="border-b border-[#f6eddc] px-3 py-3 align-top">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setAvailabilitySelectedDate(row.date);
                                        setAvailabilityMonth(row.date.slice(0, 7));
                                        if (cell.kind === "booking") openPlanningBooking(booking,cell.unit);
                                        else if (cell.kind === "free" && cell.unit.active !== false) preparePlanningAction(cell.unit,row.date,"new");
                                        else scrollToBookingSection("planner-quick-actions");
                                      }}
                                      className={
                                        "min-h-[88px] w-full rounded-[1.2rem] border px-3 py-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md " +
                                        cell.className
                                      }
                                    >
                                      <div className="flex items-start justify-between gap-2">
                                        <div>
                                          <div className="text-sm font-black">{cell.label}</div>
                                          <div className="mt-1 text-[11px] font-bold opacity-70">
                                            {cell.kind === "free" ? "Disponibile" : cell.kind === "booking" ? sourceLabel : "Controllo necessario"}
                                          </div>
                                        </div>

                                        {isStart && (
                                          <span className="rounded-full bg-white/80 px-2 py-1 text-[10px] font-black">
                                            IN
                                          </span>
                                        )}
                                      </div>

                                      {booking ? (
                                        <div className="mt-3 space-y-1">
                                          <div className="line-clamp-1 text-sm font-black">
                                            {guest}
                                          </div>

                                          <div className="flex flex-wrap gap-1 text-[11px] font-bold opacity-80">
                                            <span>{formatDate(booking.checkIn).slice(0, 5)}</span>
                                            <span>→</span>
                                            <span>{formatDate(booking.checkOut).slice(0, 5)}</span>
                                            <span>·</span>
                                            <span>{booking.nights || getNightsCount(booking.checkIn, booking.checkOut)} notti</span>
                                          </div>

                                          {price > 0 && (
                                            <div className="text-xs font-black">
                                              {formatEuro(price)}
                                            </div>
                                          )}
                                        </div>
                                      ) : (
                                        <div className="mt-3 text-xs font-bold opacity-80">
                                          {cell.kind === "free" && cell.unit.active !== false ? "+ Nuova prenotazione" : cell.kind === "free" ? "Unità non attiva" : "Non usare come disponibilità."}
                                        </div>
                                      )}

                                      {isEndPreview && (
                                        <div className="mt-2 text-[10px] font-black opacity-60">
                                          giorno partenza
                                        </div>
                                      )}
                                    </button>
                                    {cell.kind === "free" && cell.unit.active !== false && (
                                      <button type="button" className="mt-1 w-full rounded-lg border border-[#d7c49f] bg-white px-2 py-1 text-xs font-bold text-[#0a1d35]"
                                        onClick={() => preparePlanningAction(cell.unit,row.date,"block")}>Blocca date</button>
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div id="planner-day-details" className="mt-8 scroll-mt-32 grid gap-5 xl:grid-cols-[0.9fr_1.4fr]">
                  <div className="rounded-[1.8rem] border border-[#d8c7a6] bg-[#0a1d35] p-6 text-white shadow-sm">
                    <p className="text-xs uppercase tracking-[0.3em] text-[#f6d899]">
                      Giorno selezionato
                    </p>
                    <h3 className="mt-3 font-serif text-4xl">
                      {formatDate(availabilityCalendar.selectedDate)}
                    </h3>

                    <div className="mt-6 grid grid-cols-2 gap-3">
                      <div className="rounded-2xl bg-white/10 p-4">
                        <div className="text-3xl font-black">
                          {availabilityCalendar.selectedRows.filter((row) => row.unit.active !== false && row.kind === "free").length}
                        </div>
                        <div className="text-sm text-white/70">Alloggi liberi</div>
                      </div>

                      <div className="rounded-2xl bg-white/10 p-4">
                        <div className="text-3xl font-black">
                          {availabilityCalendar.selectedRows.filter((row) => row.unit.active !== false && row.kind === "booking" && row.priority === 4).length}
                        </div>
                        <div className="text-sm text-white/70">Occupati</div>
                      </div>

                      <div className="rounded-2xl bg-white/10 p-4">
                        <div className="text-3xl font-black">
                          {availabilityCalendar.selectedRows.filter((row) => row.unit.active !== false && row.kind === "booking" && row.priority === 2).length}
                        </div>
                        <div className="text-sm text-white/70">Richieste</div>
                      </div>

                      <div className="rounded-2xl bg-white/10 p-4">
                        <div className="text-3xl font-black">
                          {availabilityCalendar.selectedRows.filter((row) => row.unit.active !== false && row.kind === "booking" && row.priority === 3).length}
                        </div>
                        <div className="text-sm text-white/70">Blocchi</div>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-[1.8rem] border border-[#d8c7a6] bg-[#faf6ee] p-5">
                    <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                      <div>
                        <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                          Schede alloggi
                        </p>
                        <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                          Dettaglio disponibilità e prenotazioni
                        </h3>
                      </div>
                    </div>

                    <div className="mt-5 grid gap-4 lg:grid-cols-2">
                      {availabilityCalendar.selectedRows.map((row) => {
                        const booking = row.booking;
                        const whatsappNumber = normalizePhoneForWhatsApp(booking?.guestPhone);

                        return (
                          <div
                            key={row.unit.id}
                            className="overflow-hidden rounded-[1.4rem] border border-[#e4d8c2] bg-white shadow-sm"
                          >
                            <div className={"border-b px-5 py-4 " + row.className}>
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <p className="text-xs uppercase tracking-[0.18em] opacity-70">
                                    {row.unit.displayName}{row.unit.active === false ? " · BOZZA / NON PRENOTABILE" : ""}
                                  </p>
                                  <h4 className="mt-1 text-xl font-black">
                                    {row.label}
                                  </h4>
                                </div>
                                <Pill className={row.className}>{row.label}</Pill>
                              </div>
                            </div>

                            {row.kind !== "booking" ? (
                              <div className="p-5">
                                <p className="text-sm font-semibold">{row.kind === "free" ? "Nessuna prenotazione o notte attiva rilevata." : row.kind === "conflict" ? "Disallineamento tra prenotazioni e notti. Verificare prima di procedere." : "Disponibilità non verificata."}</p>
                                {row.kind === "free" && row.unit.active !== false && <div className="mt-3 flex flex-wrap gap-2">
                                  <SmallButton onClick={() => preparePlanningAction(row.unit,availabilityCalendar.selectedDate,"new")} className="bg-[#0a1d35] text-white">Nuova prenotazione</SmallButton>
                                  <SmallButton onClick={() => preparePlanningAction(row.unit,availabilityCalendar.selectedDate,"block")} className="bg-[#9b6b25] text-white">Blocca date</SmallButton>
                                </div>}
                                {row.kind === "conflict" && row.matches.map(b => <div key={b.id} className="mt-2"><SmallButton onClick={() => openPlanningBooking(b,row.unit)} className="bg-[#0a1d35] text-white">Apri dettagli · {b.guestName || "Prenotazione"}</SmallButton></div>)}
                              </div>
                            ) : (
                              <div className="space-y-4 p-5 text-sm text-[#0a1d35]">
                                <div className="grid gap-3 md:grid-cols-2">
                                  <DetailRow label="Ospite / motivo" value={booking.guestName || booking.notes || "Prenotazione"} />
                                  <DetailRow label="Telefono" value={booking.guestPhone || "-"} />
                                  <DetailRow label="Email" value={booking.guestEmail || "-"} />
                                  <DetailRow label="Origine" value={getSourceLabel(booking.source)} />
                                  <DetailRow label="Stato" value={getStatusLabel(booking.status)} />
                                  <DetailRow label="Pagamento" value={getPaymentLabel(booking.paymentStatus)} />
                                  <DetailRow label="Arrivo" value={formatDate(booking.checkIn)} />
                                  <DetailRow label="Partenza" value={formatDate(booking.checkOut)} />
                                  <DetailRow label="Notti" value={booking.nights || getNightsCount(booking.checkIn, booking.checkOut)} />
                                  <DetailRow label="Prezzo" value={formatEuro(row.totalPrice)} />
                                  <DetailRow label="Saldo residuo" value={formatEuro(row.balanceDue)} />
                                  <DetailRow label="WelcoMate" value={getWelcomateLabel(booking.welcomateStatus)} />
                                </div>

                                {(booking.notes || booking.internalNotes) && (
                                  <div className="rounded-2xl bg-[#faf6ee] p-4 leading-6">
                                    <div className="font-bold text-[#9b6b25]">Note</div>
                                    <div className="mt-1">{booking.internalNotes || booking.notes}</div>
                                  </div>
                                )}

                                <div className="flex flex-wrap gap-2">
                                  <SmallButton onClick={() => openPlanningBooking(booking,row.unit)} className="bg-[#0a1d35] text-white">Apri dettagli</SmallButton>

                                  {whatsappNumber && booking.status !== "blocked" && (
                                    <a
                                      href={"https://wa.me/" + whatsappNumber + "?text=" + buildWhatsAppMessage(booking, settings)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="rounded-full bg-green-600 px-4 py-2 text-sm font-bold text-white"
                                    >
                                      WhatsApp
                                    </a>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "internal" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Registro operativo
              </p>
              <h2 className="mt-2 font-serif text-3xl">Registro interno avanzato</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Qui puoi registrare manutenzioni, problemi ospiti, pulizie, note amministrative
                e promemoria interni. Ogni nota resta nello storico e può essere chiusa o riaperta.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-4">
                <StatCard title="Aperte" value={internalRecordStats.open} icon={RefreshCcw} subtitle="Da seguire" />
                <StatCard title="Alta priorità" value={internalRecordStats.highPriority} icon={Lock} subtitle="Attenzione" />
                <StatCard title="Entro 7 giorni" value={internalRecordStats.dueSoon} icon={CalendarDays} subtitle="Scadenze vicine" />
                <StatCard title="Chiuse" value={internalRecordStats.closed} icon={ShieldCheck} subtitle="Completate" />
              </div>

              <form onSubmit={createInternalRecord} className="mt-8 rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                  Nuova nota interna
                </p>
                <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                  Aggiungi al registro
                </h3>

                <div className="mt-5 grid gap-4 md:grid-cols-3">
                  <FormField label="Categoria">
                    <select
                      value={internalRecordForm.category}
                      onChange={(event) =>
                        setInternalRecordForm({
                          ...internalRecordForm,
                          category: event.target.value,
                        })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                    >
                      <option value="nota">Nota generale</option>
                      <option value="manutenzione">Manutenzione</option>
                      <option value="pulizia">Pulizia</option>
                      <option value="problema_ospite">Problema ospite</option>
                      <option value="amministrativo">Amministrativo</option>
                      <option value="promemoria">Promemoria</option>
                    </select>
                  </FormField>

                  <FormField label="Priorità">
                    <select
                      value={internalRecordForm.priority}
                      onChange={(event) =>
                        setInternalRecordForm({
                          ...internalRecordForm,
                          priority: event.target.value,
                        })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                    >
                      <option value="Alta">Alta</option>
                      <option value="Media">Media</option>
                      <option value="Bassa">Bassa</option>
                    </select>
                  </FormField>

                  <FormField label="Scadenza / data controllo">
                    <input
                      type="date"
                      value={internalRecordForm.dueDate}
                      onChange={(event) =>
                        setInternalRecordForm({
                          ...internalRecordForm,
                          dueDate: event.target.value,
                        })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Titolo">
                    <input
                      value={internalRecordForm.title}
                      onChange={(event) =>
                        setInternalRecordForm({
                          ...internalRecordForm,
                          title: event.target.value,
                        })
                      }
                      placeholder="Es. Controllare climatizzatore"
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Collega prenotazione">
                    <select
                      value={internalRecordForm.linkedBookingId}
                      onChange={(event) =>
                        setInternalRecordForm({
                          ...internalRecordForm,
                          linkedBookingId: event.target.value,
                        })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                    >
                      <option value="">Nessuna prenotazione collegata</option>
                      {bookings
                        .filter((booking) => booking.status !== "cancelled")
                        .map((booking) => (
                          <option key={booking.id} value={booking.id}>
                            {booking.guestName || "Prenotazione"} · {formatDate(booking.checkIn)} - {formatDate(booking.checkOut)}
                          </option>
                        ))}
                    </select>
                  </FormField>

                  <div className="flex items-end">
                    <button
                      type="submit"
                      className="w-full rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white"
                    >
                      Salva nota
                    </button>
                  </div>

                  <div className="md:col-span-3">
                    <FormField label="Nota dettagliata">
                      <textarea
                        value={internalRecordForm.note}
                        onChange={(event) =>
                          setInternalRecordForm({
                            ...internalRecordForm,
                            note: event.target.value,
                          })
                        }
                        placeholder="Scrivi cosa è successo, cosa va fatto, chi deve controllare o cosa è stato deciso."
                        className="min-h-32 w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                      />
                    </FormField>
                  </div>
                </div>
              </form>

              {(() => {
                const selectedPreparationBooking = preparationStats.rows.find(
                  (booking) => booking.id === selectedBookingId
                );

                if (!selectedPreparationBooking) return null;

                return (
                  <div className="mt-6 rounded-[1.5rem] border border-blue-200 bg-blue-50 p-5 text-blue-950">
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                      <div>
                        <p className="text-sm font-black uppercase tracking-[0.22em] text-blue-800">
                          Pulizia selezionata
                        </p>
                        <h3 className="mt-2 text-2xl font-black">
                          {selectedPreparationBooking.guestName || "Prenotazione"}
                        </h3>
                        <p className="mt-2 text-sm leading-6">
                          Check-out: {formatDate(selectedPreparationBooking.checkOut)} · Stato:
                          {" "}
                          {getPreparationLabel(selectedPreparationBooking.preparationStatus)}
                        </p>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <SmallButton
                          onClick={() => setPreparationStatus(selectedPreparationBooking, "to_do")}
                          className="bg-red-900 text-white"
                        >
                          Da fare
                        </SmallButton>

                        <SmallButton
                          onClick={() => setPreparationStatus(selectedPreparationBooking, "in_progress")}
                          className="bg-[#f5c84b] text-[#0a1d35]"
                        >
                          In corso
                        </SmallButton>

                        <SmallButton
                          onClick={() => setPreparationStatus(selectedPreparationBooking, "completed")}
                          className="bg-green-700 text-white"
                        >
                          Pronta
                        </SmallButton>

                        <SmallButton
                          onClick={() => updatePreparationNote(selectedPreparationBooking)}
                          className="bg-[#9b6b25] text-white"
                        >
                          Nota
                        </SmallButton>

                        <SmallButton
                          onClick={() => {
                            setSelectedBookingId(selectedPreparationBooking.id);
                            setActiveTab("calendar");
                          }}
                          className="bg-[#0a1d35] text-white"
                        >
                          Apri dettagli
                        </SmallButton>
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div className="mt-8 rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                  Storico registro
                </p>
                <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                  Note operative
                </h3>

                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[1520px] table-fixed border-collapse text-left">
                    <colgroup>
                      <col style={{ width: "160px" }} />
                      <col style={{ width: "220px" }} />
                      <col style={{ width: "230px" }} />
                      <col style={{ width: "170px" }} />
                      <col style={{ width: "180px" }} />
                      <col style={{ width: "380px" }} />
                      <col style={{ width: "180px" }} />
                    </colgroup>
                    <thead>
                      <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                        <th className="py-3">Stato</th>
                        <th className="py-3">Priorità</th>
                        <th className="py-3">Categoria</th>
                        <th className="py-3">Titolo</th>
                        <th className="py-3">Scadenza</th>
                        <th className="py-3">Prenotazione</th>
                        <th className="py-3">Nota</th>
                        <th className="py-3">Azioni</th>
                      </tr>
                    </thead>

                    <tbody>
                      {visibleInternalRecords.length === 0 && (
                        <tr>
                          <td colSpan="8" className="py-8 text-center text-[#555]">
                            Nessuna nota interna registrata.
                          </td>
                        </tr>
                      )}

                      {visibleInternalRecords.map((record) => (
                        <tr key={record.id} className="border-b border-[#f0e6d5] align-top">
                          <td className="py-4">
                            <Pill
                              className={
                                record.status === "closed"
                                  ? "border-green-200 bg-green-50 text-green-900"
                                  : "border-amber-200 bg-amber-50 text-amber-900"
                              }
                            >
                              {record.status === "closed" ? "Chiusa" : "Aperta"}
                            </Pill>
                          </td>
                          <td className="py-4">
                            <Pill
                              className={
                                record.priority === "Alta"
                                  ? "border-red-200 bg-red-50 text-red-900"
                                  : record.priority === "Bassa"
                                    ? "border-slate-200 bg-slate-100 text-slate-900"
                                    : "border-amber-200 bg-amber-50 text-amber-900"
                              }
                            >
                              {record.priority || "Media"}
                            </Pill>
                          </td>
                          <td className="py-4">{String(record.category || "nota").replaceAll("_", " ")}</td>
                          <td className="py-4 font-semibold">{record.title || "-"}</td>
                          <td className="py-4">{formatDate(record.dueDate)}</td>
                          <td className="py-4">
                            {record.linkedGuestName
                              ? record.linkedGuestName + " · " + formatDate(record.linkedCheckIn)
                              : "-"}
                          </td>
                          <td className="py-4 text-sm leading-6 text-[#555]">
                            {record.note || "-"}
                          </td>
                          <td className="py-4">
                            <div className="flex flex-wrap gap-2">
                              {record.linkedBookingId && (
                                <SmallButton
                                  onClick={() => {
                                    setSelectedBookingId(record.linkedBookingId);
                                    setActiveTab("calendar");
                                  }}
                                  className="bg-[#0a1d35] text-white"
                                >
                                  Apri prenotazione
                                </SmallButton>
                              )}

                              {record.status === "closed" ? (
                                <SmallButton
                                  onClick={() => setInternalRecordStatus(record, "open")}
                                  className="bg-[#f5c84b] text-[#0a1d35]"
                                >
                                  Riapri
                                </SmallButton>
                              ) : (
                                <SmallButton
                                  onClick={() => setInternalRecordStatus(record, "closed")}
                                  className="bg-green-700 text-white"
                                >
                                  Chiudi
                                </SmallButton>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
                  Il registro interno non modifica disponibilità, prenotazioni o pagamenti.
                  Serve come storico operativo e controllo interno della struttura.
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "preparation" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Pulizie e preparazione
              </p>
              <h2 className="mt-2 font-serif text-3xl">Preparazione alloggio</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Lista operativa delle pulizie da completare dopo il check-out.
                Il prossimo arrivo viene mostrato solo se è vicino, entro 7 giorni, così non mischia prenotazioni lontane.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-3">
                <StatCard title="Check-out oggi" value={preparationStats.todayRows.length} icon={CalendarDays} subtitle="Da preparare" />
                <StatCard title="Turnover stesso giorno" value={preparationStats.sameDayRows.length} icon={RefreshCcw} subtitle="Priorità alta" />
                <StatCard title="Da fare" value={preparationStats.toDoRows.length} icon={Lock} subtitle="Non iniziate" />
                <StatCard title="In corso" value={preparationStats.inProgressRows.length} icon={Search} subtitle="Parziali" />
                <StatCard title="Completate" value={preparationStats.completedRows.length} icon={ShieldCheck} subtitle="Pronte" />
                <StatCard title="Non pronte" value={preparationStats.notReadyRows.length} icon={CreditCard} subtitle="Da controllare" />
              </div>

              <div className="mt-8 rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                  Lista pulizie
                </p>
                <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                  Check-out e preparazione
                </h3>
                <p className="mt-2 text-sm leading-6 text-[#555]">
                  Segna i controlli completati e aggiorna lo stato dell'alloggio.
                </p>

                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[1350px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                        <th className="py-3">Check-out</th>
                        <th className="py-3">Pulizia per ospite</th>
                        <th className="py-3">Arrivo vicino</th>
                        <th className="py-3">Stato</th>
                        <th className="py-3">Controlli</th>
                        <th className="py-3">Nota</th>
                        <th className="py-3">Azioni</th>
                      </tr>
                    </thead>

                    <tbody>
                      {preparationStats.rows.length === 0 && (
                        <tr>
                          <td colSpan="7" className="py-8 text-center text-[#555]">
                            Nessuna pulizia da completare.
                          </td>
                        </tr>
                      )}

                      {preparationStats.rows.map((booking) => {
                        const checks = booking.preparationChecks || {};
                        const checkItems = [
                          ["cleaning", "Pulizia"],
                          ["bathroom", "Bagno"],
                          ["kitchen", "Cucina"],
                          ["linen", "Biancheria"],
                          ["keys", "Chiavi"],
                          ["finalCheck", "Controllo finale"],
                        ];

                        return (
                          <tr
                            key={booking.id}
                            className={
                              "border-b border-[#f0e6d5] align-top transition " +
                              (booking.id === selectedBookingId
                                ? "bg-blue-50 ring-2 ring-blue-200"
                                : "")
                            }
                          >
                            <td className="py-4">
                              <div className="font-semibold">{formatDate(booking.checkOut)}</div>
                              {booking.isTodayCheckout && (
                                <Pill className="mt-2 border-red-200 bg-red-50 text-red-900">
                                  Oggi
                                </Pill>
                              )}
                              {booking.isSameDayTurnover && (
                                <Pill className="mt-2 border-red-200 bg-red-50 text-red-900">
                                  Turnover
                                </Pill>
                              )}
                            </td>
                            <td className="py-4 pr-4 font-semibold whitespace-nowrap">{booking.guestName || "-"}</td>
                            <td className="py-4">
                              {booking.nextBooking ? (
                                <div>
                                  <div className="font-semibold">
                                    {booking.nextBooking.guestName || "Prossimo ospite"}
                                  </div>
                                  <div className="text-sm text-[#555]">
                                    {formatDate(booking.nextBooking.checkIn)}
                                  </div>
                                </div>
                              ) : (
                                <div className="text-sm leading-6 text-[#555]">
                                  Nessun arrivo entro 7 giorni
                                </div>
                              )}
                            </td>
                            <td className="py-4">
                              <Pill className={getPreparationClass(booking.preparationStatus)}>
                                {getPreparationLabel(booking.preparationStatus)}
                              </Pill>
                              <div className="mt-2 text-xs text-[#555]">
                                {booking.preparationCompletedChecks}/{booking.preparationTotalChecks} controlli
                              </div>
                            </td>
                            <td className="py-4">
                              <div className="grid gap-2 md:grid-cols-2">
                                {checkItems.map(([key, label]) => (
                                  <label key={key} className="flex items-center gap-2 rounded-xl bg-white px-3 py-2 text-sm">
                                    <input
                                      type="checkbox"
                                      checked={Boolean(checks[key])}
                                      onChange={(event) =>
                                        setPreparationCheck(booking, key, event.target.checked)
                                      }
                                    />
                                    <span>{label}</span>
                                  </label>
                                ))}
                              </div>
                            </td>
                            <td className="py-4 text-sm leading-6 text-[#555]">
                              {booking.preparationNote || "-"}
                            </td>
                            <td className="py-4">
                              <div className="flex flex-wrap gap-2">
                                <SmallButton
                                  onClick={() => setPreparationStatus(booking, "to_do")}
                                  className="bg-red-900 text-white"
                                >
                                  Da fare
                                </SmallButton>

                                <SmallButton
                                  onClick={() => setPreparationStatus(booking, "in_progress")}
                                  className="bg-[#f5c84b] text-[#0a1d35]"
                                >
                                  In corso
                                </SmallButton>

                                <SmallButton
                                  onClick={() => setPreparationStatus(booking, "completed")}
                                  className="bg-green-700 text-white"
                                >
                                  Completata
                                </SmallButton>

                                <SmallButton
                                  onClick={() => updatePreparationNote(booking)}
                                  className="bg-[#9b6b25] text-white"
                                >
                                  Nota
                                </SmallButton>

                                <SmallButton
                                  onClick={() => updateCleaningCost(booking)}
                                  className="bg-green-700 text-white"
                                >
                                  Costo €
                                </SmallButton>

                                <SmallButton
                                  onClick={() => {
                                    setSelectedBookingId(booking.id);
                                    setActiveTab("calendar");
                                  }}
                                  className="bg-[#0a1d35] text-white"
                                >
                                  Apri dettagli
                                </SmallButton>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
                  La scheda Pulizie aggiorna solo lo stato di preparazione della prenotazione.
                  Non modifica calendario, pagamenti o disponibilità pubblica.
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "checkin" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Check-in operativo
              </p>
              <h2 className="mt-2 font-serif text-3xl">Arrivi da preparare</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Lista pratica degli arrivi di oggi e dei prossimi 7 giorni, con pagamento,
                WelcoMate, qualità dati, telefono e note operative.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-3">
                <StatCard title="Arrivi oggi" value={checkinStats.todayRows.length} icon={CalendarDays} subtitle="Check-in odierni" />
                <StatCard title="Entro 7 giorni" value={checkinStats.rows.length} icon={RefreshCcw} subtitle="Arrivi vicini" />
                <StatCard title="Pronti" value={checkinStats.readyRows.length} icon={ShieldCheck} subtitle="Operativi completi" />
                <StatCard title="Non pronti" value={checkinStats.notReadyRows.length} icon={Lock} subtitle="Richiedono controllo" />
                <StatCard title="Saldi aperti" value={checkinStats.openBalanceRows.length} icon={CreditCard} subtitle="Da incassare" />
                <StatCard title="WelcoMate" value={checkinStats.welcomateRows.length} icon={MessageCircle} subtitle="Da gestire" />
              </div>

              <div className="mt-8 rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                  Lista check-in
                </p>
                <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                  Arrivi operativi
                </h3>
                <p className="mt-2 text-sm leading-6 text-[#555]">
                  Usa questa tabella per preparare gli arrivi senza entrare in ogni scheda.
                </p>

                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[1250px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                        <th className="py-3">Arrivo</th>
                        <th className="py-3">Ospite</th>
                        <th className="py-3">Telefono</th>
                        <th className="py-3">Qualità </th>
                        <th className="py-3">Pagamento</th>
                        <th className="py-3">Saldo</th>
                        <th className="py-3">WelcoMate</th>
                        <th className="py-3">Note interne</th>
                        <th className="py-3">Azioni</th>
                      </tr>
                    </thead>

                    <tbody>
                      {checkinStats.rows.length === 0 && (
                        <tr>
                          <td colSpan="9" className="py-8 text-center text-[#555]">
                            Nessun check-in nei prossimi 7 giorni.
                          </td>
                        </tr>
                      )}

                      {checkinStats.rows.map((booking) => {
                        const whatsappNumber = normalizePhoneForWhatsApp(booking.guestPhone);

                        return (
                          <tr key={booking.id} className="border-b border-[#f0e6d5] align-top">
                            <td className="py-4">
                              <div className="font-semibold">{formatDate(booking.checkIn)}</div>
                              {booking.isToday && (
                                <Pill className="mt-2 border-red-200 bg-red-50 text-red-900">
                                  Oggi
                                </Pill>
                              )}
                            </td>
                            <td className="py-4 font-semibold">{booking.guestName || "-"}</td>
                            <td className="py-4">{booking.guestPhone || "-"}</td>
                            <td className="py-4">
                              <Pill className={getReadinessClass(booking.readiness)}>
                                {booking.readiness.label}
                              </Pill>
                            </td>
                            <td className="py-4 pr-4 whitespace-nowrap">{getPaymentLabel(booking.paymentStatus)}</td>
                            <td className="py-4 font-bold text-[#0a1d35]">
                              {formatEuro(booking.balanceDue)}
                            </td>
                            <td className="py-4 pr-6 whitespace-nowrap">{getWelcomateLabel(booking.welcomateStatus)}</td>
                            <td className="py-4 pr-6 text-sm leading-6 text-[#555]">
                              {booking.internalNotes || "-"}
                            </td>
                            <td className="py-4">
                              <div className="flex flex-wrap gap-2">
                                <SmallButton
                                  onClick={() => {
                                    setSelectedBookingId(booking.id);
                                    setActiveTab("calendar");
                                  }}
                                  className="bg-[#0a1d35] text-white"
                                >
                                  Apri dettagli
                                </SmallButton>

                                {whatsappNumber && (
                                  <a
                                    href={`https://wa.me/${whatsappNumber}?text=${buildWhatsAppMessage(
                                      booking,
                                      settings
                                    )}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="rounded-full bg-green-600 px-4 py-2 text-sm font-bold text-white"
                                  >
                                    WhatsApp
                                  </a>
                                )}

                                {booking.balanceDue > 0 && (
                                  <SmallButton
                                    onClick={() =>
                                      setManualPaymentStatus(
                                        booking,
                                        "paid",
                                        "saldo_pagato_da_checkin"
                                      )
                                    }
                                    className="bg-green-700 text-white"
                                  >
                                    Segna saldo pagato
                                  </SmallButton>
                                )}

                                {booking.welcomateOpen && (
                                  <SmallButton
                                    onClick={() => copyWelcomateAndMarkSent(booking)}
                                    className="bg-[#9b6b25] text-white"
                                  >
                                    Copia WelcoMate
                                  </SmallButton>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
                  Il Check-in operativo non cambia nulla automaticamente. Usa solo pulsanti espliciti
                  per pagamento, WhatsApp, WelcoMate o apertura dettagli.
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "quality" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Qualità dati
              </p>
              <h2 className="mt-2 font-serif text-3xl">Prenotazioni pronte o da completare</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Questa sezione controlla la qualità operativa delle prenotazioni:
                prezzo, contatti, pagamento, WelcoMate e consensi quando arrivano dal sito.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-4">
                <StatCard title="Pronte" value={qualityStats.readyRows.length} icon={ShieldCheck} subtitle="Complete operative" />
                <StatCard title="Da completare" value={qualityStats.toCompleteRows.length} icon={Lock} subtitle="Mancano dati importanti" />
                <StatCard title="Da controllare" value={qualityStats.toCheckRows.length} icon={RefreshCcw} subtitle="Verifiche consigliate" />
                <StatCard title="Problemi pagamento" value={qualityStats.paymentProblemRows.length} icon={CreditCard} subtitle="Saldo o stato pagamento" />
                <StatCard title="Senza prezzo" value={qualityStats.missingPriceRows.length} icon={Search} subtitle="Totale mancante" />
                <StatCard title="Contatti mancanti" value={qualityStats.missingContactRows.length} icon={Mail} subtitle="Telefono o email" />
                <StatCard title="WelcoMate" value={qualityStats.welcomateProblemRows.length} icon={MessageCircle} subtitle="Da inviare o controllare" />
                <StatCard title="Totale controllate" value={qualityStats.rows.length} icon={CalendarDays} subtitle="Prenotazioni attive" />
              </div>

              <div className="mt-8 rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                  Verifica operativa
                </p>
                <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                  Lista qualità dati
                </h3>
                <p className="mt-2 text-sm leading-6 text-[#555]">
                  Apri le prenotazioni non pronte e completa i dati mancanti.
                </p>

                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[1100px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                        <th className="py-3">Qualità </th>
                        <th className="py-3">Ospite</th>
                        <th className="py-3">Date</th>
                        <th className="py-3">Pagamento</th>
                        <th className="py-3">WelcoMate</th>
                        <th className="py-3 pr-6">Problemi rilevati</th>
                        <th className="py-3">Azioni</th>
                      </tr>
                    </thead>

                    <tbody>
                      {qualityStats.rows.length === 0 && (
                        <tr>
                          <td colSpan="7" className="py-8 text-center text-[#555]">
                            Nessuna prenotazione attiva da controllare.
                          </td>
                        </tr>
                      )}

                      {qualityStats.rows.map((booking) => {
                        const readiness = getBookingReadiness(booking);

                        return (
                          <tr key={booking.id} className="border-b border-[#f0e6d5] align-top">
                            <td className="py-4">
                              <Pill className={getReadinessClass(readiness)}>
                                {readiness.label}
                              </Pill>
                            </td>
                            <td className="py-4 font-semibold">{booking.guestName || "-"}</td>
                            <td className="py-4">
                              {formatDate(booking.checkIn)} - {formatDate(booking.checkOut)}
                            </td>
                            <td className="py-4">{getPaymentLabel(booking.paymentStatus)}</td>
                            <td className="py-4">{getWelcomateLabel(booking.welcomateStatus)}</td>
                            <td className="py-4 text-sm text-[#555]">
                              {readiness.issues.length === 0
                                ? "Nessun problema"
                                : readiness.issues.join(" · ")}
                            </td>
                            <td className="py-4">
                              <div className="flex flex-wrap gap-2">
                                <SmallButton
                                  onClick={() => {
                                    setSelectedBookingId(booking.id);
                                    setActiveTab("calendar");
                                  }}
                                  className="bg-[#0a1d35] text-white"
                                >
                                  Apri dettagli
                                </SmallButton>

                                {readiness.issues.some((issue) => issue.includes("Saldo")) && (
                                  <SmallButton
                                    onClick={() =>
                                      setManualPaymentStatus(
                                        booking,
                                        "paid",
                                        "saldo_pagato_da_qualita_dati"
                                      )
                                    }
                                    className="bg-green-700 text-white"
                                  >
                                    Segna saldo pagato
                                  </SmallButton>
                                )}

                                {readiness.issues.some((issue) => issue.includes("WelcoMate")) && (
                                  <SmallButton
                                    onClick={() => copyWelcomateAndMarkSent(booking)}
                                    className="bg-[#9b6b25] text-white"
                                  >
                                    Copia WelcoMate
                                  </SmallButton>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
                  Questo controllo non modifica automaticamente le prenotazioni.
                  Serve per evitare dati mancanti prima del check-in.
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "backup" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Backup dati
              </p>
              <h2 className="mt-2 font-serif text-3xl">Export e sicurezza dati</h2>
              <div className="mt-5 rounded-2xl border border-[#d7c49f] bg-[#faf6ee] p-5">
                <h3 className="text-xl font-bold">Backup automatico privato</h3>
                <p className="mt-2 text-sm leading-6">Verifica il file giornaliero direttamente nell'archivio privato. Il controllo verifica checksum e decodifica di tutti i documenti; non è un ripristino sul database.</p>
                <div className="mt-4 flex flex-wrap gap-3">
                  <SmallButton disabled={backupLoading} onClick={() => checkDailyBackup(false)} className="bg-[#0a1d35] text-white">Verifica backup di oggi</SmallButton>
                  <SmallButton disabled={backupLoading} onClick={() => checkDailyBackup(true)} className="bg-green-700 text-white">Crea backup se mancante</SmallButton>
                </div>
                <div className="mt-4 text-sm" role="status" aria-live="polite">
                  {backupLoading ? "Verifica in corso..." : !dailyBackup ? "Stato non ancora verificato." :
                    dailyBackup.verified === true ? (
                      <div className="rounded-xl border border-green-200 bg-green-50 p-4 text-green-900">
                        <p className="font-bold">Backup verificato</p>
                        <p>Data UTC: {dailyBackup.day} · {dailyBackup.collections} collezioni · {dailyBackup.documents} documenti</p>
                        <p>Creato: {formatDateTime(dailyBackup.createdAt)}</p>
                      </div>
                    ) : dailyBackup.state === "missing" ? "Nessun backup trovato per oggi." :
                      dailyBackup.state === "not_configured" ? "Archivio non configurato." :
                      dailyBackup.state === "forbidden" ? "Accesso riservato ad amministratori con email verificata." :
                      "Verifica non riuscita: controlla autorizzazioni e configurazione."}
                </div>
              </div>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Scarica copie CSV delle prenotazioni e del registro attività.
                Questi export sono utili per controllo interno, commercialista,
                storico operativo e sicurezza.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-5">
                <StatCard title="Prenotazioni totali" value={backupStats.allBookings} icon={CalendarDays} subtitle="Attive + cancellate" />
                <StatCard title="Future" value={backupStats.futureBookings} icon={ShieldCheck} subtitle="Attive da oggi in poi" />
                <StatCard title="Annullate" value={backupStats.cancelledBookings} icon={Trash2} subtitle="Salvate nello storico" />
                <StatCard title="Log attività " value={backupStats.activityLogs} icon={Search} subtitle="Ultimi log caricati" />
                <StatCard title="Azioni delicate" value={backupStats.deletedOrCancelledLogs} icon={Lock} subtitle="Annullamenti/eliminazioni" />
              </div>

              <div className="mt-8 grid gap-5 lg:grid-cols-2">
                <div className="rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                    Prenotazioni
                  </p>
                  <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                    Export prenotazioni CSV
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-[#555]">
                    Esporta i record prenotazione dell'unità selezionata con date,
                    ospite, stato, pagamento, totale, caparra e note.
                  </p>

                  <div className="mt-5 flex flex-wrap gap-3">
                    <SmallButton
                      onClick={() => exportBookingsCsv("all")}
                      className="bg-[#0a1d35] px-5 py-3 text-white"
                    >
                      Esporta tutte
                    </SmallButton>

                    <SmallButton
                      onClick={() => exportBookingsCsv("future")}
                      className="bg-green-700 px-5 py-3 text-white"
                    >
                      Esporta future
                    </SmallButton>

                    <SmallButton
                      onClick={() => exportBookingsCsv("cancelled")}
                      className="bg-red-900 px-5 py-3 text-white"
                    >
                      Esporta cancellate
                    </SmallButton>
                  </div>
                </div>

                <div className="rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                    Registro attività
                  </p>
                  <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                    Export log operativi CSV
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-[#555]">
                    Esporta i log Admin caricati: modifiche, pagamenti,
                    cancellazioni, eliminazioni, sincronizzazioni e manutenzione.
                  </p>

                  <div className="mt-5 flex flex-wrap gap-3">
                    <SmallButton
                      onClick={() => exportActivityLogsCsv("all")}
                      className="bg-[#0a1d35] px-5 py-3 text-white"
                    >
                      Esporta log attività
                    </SmallButton>

                    <SmallButton
                      onClick={() => exportActivityLogsCsv("deleted_cancelled")}
                      className="bg-red-900 px-5 py-3 text-white"
                    >
                      Solo cancellazioni/eliminazioni
                    </SmallButton>
                  </div>
                </div>
              </div>


                <div className="rounded-[1.5rem] border border-blue-200 bg-blue-50 p-5 lg:col-span-2">
                  <p className="text-sm uppercase tracking-[0.25em] text-blue-700">
                    Backup tecnico
                  </p>
                  <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                    Backup completo JSON
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-blue-950">
                    Scarica una copia tecnica con prenotazioni, impostazioni unità,
                    log attività, registro interno e visite sito caricati in Admin.
                    Non modifica nessun dato.
                  </p>

                  <div className="mt-5 flex flex-wrap gap-3">
                    <SmallButton
                      onClick={exportFullBackupJson}
                      className="bg-blue-800 px-5 py-3 text-white"
                    >
                      Scarica backup JSON completo
                    </SmallButton>
                  </div>
                </div>
              <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
                Gli export CSV vengono generati dal browser sui dati già visibili in Admin.
                Non modificano prenotazioni, calendari o pagamenti.
              </div>
            </div>
          </section>
        )}

        {activeTab === "checks" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Controllo operativo
              </p>
              <h2 className="mt-2 font-serif text-3xl">Cose da controllare</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Questa sezione ti dice cosa richiede attenzione prima del check-in:
                pagamenti, richieste, WelcoMate, dati mancanti e prenotazioni incomplete.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-3">
                <StatCard title="Richieste" value={controlsStats.requestsToConfirm.length} icon={RefreshCcw} subtitle="Da confermare" />
                <StatCard title="Saldi aperti" value={formatEuro(controlsStats.openBalanceTotal)} icon={CreditCard} subtitle={controlsStats.openBalances.length + " prenotazioni"} />
                <StatCard title="WelcoMate" value={controlsStats.welcomateToSend.length} icon={MessageCircle} subtitle="Da inviare o controllare" />
                <StatCard title="Check-in 7 giorni" value={controlsStats.checkInsSoon.length} icon={CalendarDays} subtitle="Arrivi vicini" />
                <StatCard title="Senza prezzo" value={controlsStats.missingPriceRows.length} icon={Search} subtitle="Totale mancante" />
                <StatCard title="Dati mancanti" value={controlsStats.missingContactRows.length} icon={Mail} subtitle="Telefono o email" />
              </div>

              <div className="mt-8 rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                  <div>
                    <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                      Azioni operative
                    </p>
                    <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                      Lista priorità
                    </h3>
                    <p className="mt-2 text-sm leading-6 text-[#555]">
                      Le urgenze sono vicine al check-in o delicate. Le attività future restano visibili ma separate, così non sembrano emergenze di oggi.
                    </p>
                  </div>
                </div>

                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[1050px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                        <th className="py-3">Priorità</th>
                        <th className="py-3">Tipo</th>
                        <th className="py-3">Ospite</th>
                        <th className="py-3">Date</th>
                        <th className="py-3">Dettaglio</th>
                        <th className="py-3">Azioni</th>
                      </tr>
                    </thead>

                    <tbody>
                      {controlsStats.actionRows.length === 0 && (
                        <tr>
                          <td colSpan="6" className="py-8 text-center text-[#555]">
                            Nessuna azione urgente o futura trovata.
                          </td>
                        </tr>
                      )}

                      {controlsStats.urgentActionRows.length > 0 && (
                        <tr>
                          <td colSpan="6" className="bg-red-50 px-4 py-3 font-bold text-red-900">
                            Urgenti · da controllare subito
                          </td>
                        </tr>
                      )}

                      {controlsStats.urgentActionRows.map((item) => (
                        <tr key={item.id} className="border-b border-[#f0e6d5] align-top">
                          <td className="py-4">
                            <Pill className="border-red-200 bg-red-50 text-red-900">
                              {item.priority}
                            </Pill>
                          </td>
                          <td className="py-4 font-semibold">{item.type}</td>
                          <td className="py-4">{item.booking.guestName || "-"}</td>
                          <td className="py-4">
                            {formatDate(item.booking.checkIn)} - {formatDate(item.booking.checkOut)}
                          </td>
                          <td className="py-4 text-sm text-[#555]">{item.detail}</td>
                          <td className="py-4">
                            <div className="flex flex-wrap gap-2">
                              <SmallButton
                                onClick={() => {
                                  setSelectedBookingId(item.booking.id);
                                  setActiveTab("calendar");
                                }}
                                className="bg-[#0a1d35] text-white"
                              >
                                Apri dettagli
                              </SmallButton>

                              {item.action === "confirm" && (
                                <SmallButton
                                  onClick={() => confirmBooking(item.booking)}
                                  className="bg-green-700 text-white"
                                >
                                  Conferma
                                </SmallButton>
                              )}

                              {item.action === "balance" && (
                                <SmallButton
                                  onClick={() =>
                                    setManualPaymentStatus(
                                      item.booking,
                                      "paid",
                                      "saldo_pagato_da_controlli"
                                    )
                                  }
                                  className="bg-green-700 text-white"
                                >
                                  Segna saldo pagato
                                </SmallButton>
                              )}

                              {item.action === "welcomate" && (
                                <SmallButton
                                  onClick={() => copyWelcomateAndMarkSent(item.booking)}
                                  className="bg-[#9b6b25] text-white"
                                >
                                  Copia WelcoMate
                                </SmallButton>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}

                      {controlsStats.futureActionRows.length > 0 && (
                        <tr>
                          <td colSpan="6" className="bg-amber-50 px-4 py-3 font-bold text-amber-900">
                            Futuri · da tenere sotto controllo
                          </td>
                        </tr>
                      )}

                      {controlsStats.futureActionRows.map((item) => (
                        <tr key={item.id} className="border-b border-[#f0e6d5] align-top">
                          <td className="py-4">
                            <Pill className="border-amber-200 bg-amber-50 text-amber-900">
                              {item.priority}
                            </Pill>
                          </td>
                          <td className="py-4 font-semibold">{item.type}</td>
                          <td className="py-4">{item.booking.guestName || "-"}</td>
                          <td className="py-4">
                            {formatDate(item.booking.checkIn)} - {formatDate(item.booking.checkOut)}
                          </td>
                          <td className="py-4 text-sm text-[#555]">{item.detail}</td>
                          <td className="py-4">
                            <div className="flex flex-wrap gap-2">
                              <SmallButton
                                onClick={() => {
                                  setSelectedBookingId(item.booking.id);
                                  setActiveTab("calendar");
                                }}
                                className="bg-[#0a1d35] text-white"
                              >
                                Apri dettagli
                              </SmallButton>

                              {item.action === "confirm" && (
                                <SmallButton
                                  onClick={() => confirmBooking(item.booking)}
                                  className="bg-green-700 text-white"
                                >
                                  Conferma
                                </SmallButton>
                              )}

                              {item.action === "balance" && (
                                <SmallButton
                                  onClick={() =>
                                    setManualPaymentStatus(
                                      item.booking,
                                      "paid",
                                      "saldo_pagato_da_controlli"
                                    )
                                  }
                                  className="bg-green-700 text-white"
                                >
                                  Segna saldo pagato
                                </SmallButton>
                              )}

                              {item.action === "welcomate" && (
                                <SmallButton
                                  onClick={() => copyWelcomateAndMarkSent(item.booking)}
                                  className="bg-[#9b6b25] text-white"
                                >
                                  Copia WelcoMate
                                </SmallButton>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
                  Questa scheda non modifica nulla da sola: ti mostra cosa controllare e usa solo pulsanti espliciti per le azioni operative.
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "economy" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Controllo economico
              </p>
              <h2 className="mt-2 font-serif text-3xl">Dashboard economica</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Vista interna per controllare incassi, saldi da ricevere, notti vendute
                e valore medio delle prenotazioni dell'unità selezionata.
              </p>

              <div className="mt-6 rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <div className="grid gap-4 lg:grid-cols-4">
                  <label className="block">
                    <span className="mb-2 block text-sm font-semibold">Periodo</span>
                    <select
                      value={economyPeriod}
                      onChange={(event) => setEconomyPeriod(event.target.value)}
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4 font-semibold outline-none"
                    >
                      <option value="all">Tutto</option>
                      <option value="today">Oggi</option>
                      <option value="month">Questo mese</option>
                      <option value="year">Questo anno</option>
                      <option value="custom">Personalizzato</option>
                    </select>
                  </label>

                  <label className="block">
                    <span className="mb-2 block text-sm font-semibold">Da data</span>
                    <input
                      type="date"
                      value={economyDateFrom}
                      onChange={(event) => {
                        setEconomyDateFrom(event.target.value);
                        setEconomyPeriod("custom");
                      }}
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4 font-semibold outline-none"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-2 block text-sm font-semibold">A data</span>
                    <input
                      type="date"
                      value={economyDateTo}
                      onChange={(event) => {
                        setEconomyDateTo(event.target.value);
                        setEconomyPeriod("custom");
                      }}
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4 font-semibold outline-none"
                    />
                  </label>

                  <div className="flex items-end">
                    <button
                      type="button"
                      onClick={() => {
                        setEconomyPeriod("all");
                        setEconomyDateFrom("");
                        setEconomyDateTo("");
                      }}
                      className="w-full rounded-full border border-[#0a1d35] bg-white px-5 py-4 font-bold text-[#0a1d35]"
                    >
                      Azzera filtro
                    </button>
                  </div>
                </div>

                <p className="mt-4 text-sm leading-6 text-[#555]">
                  Prenotazioni considerate nel periodo: <strong>{economyStats.filteredCount}</strong>.
                  Il filtro usa la data di arrivo della prenotazione.
                </p>

                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={exportEconomyCsv}
                    disabled={!economyStats.reportRows || economyStats.reportRows.length === 0}
                    className="rounded-full bg-[#0a1d35] px-5 py-3 font-bold text-white transition hover:bg-[#132f52] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Esporta CSV
                  </button>
                </div>
              </div>

              <div className="mt-6 rounded-[1.5rem] border border-[#d7c49f] bg-[#faf6ee] p-5">
                <h3 className="text-xl font-bold">Contabilità riconciliata</h3>
                <p className="mt-2 text-sm leading-6">Totali cumulativi verificati dall'amministratore su ricevute o estratti conto. Il periodo segue la data di arrivo, non la data dei movimenti bancari. Le prenotazioni non riconciliate o da aggiornare non confluiscono negli incassi verificati.</p>
                {!calendarLoaded.bookings ? <p role="alert" className="mt-3 text-red-800">Dati delle prenotazioni non caricati: riepilogo non disponibile.</p> : <>
                  <div className="mt-4 grid gap-3 md:grid-cols-3">
                    <DetailRow label="Ricavi prenotazioni confermate" value={formatEuro(reconciledEconomy.totals.revenue / 100)} />
                    <DetailRow label="Incassi netti da rimborsi verificati" value={formatEuro(reconciledEconomy.totals.received / 100)} />
                    <DetailRow label="Saldi verificati ancora aperti" value={formatEuro(reconciledEconomy.totals.due / 100)} />
                    <DetailRow label="Commissioni registrate" value={formatEuro(reconciledEconomy.totals.commission / 100)} />
                    <DetailRow label="Pulizie / manutenzione / altro" value={formatEuro((reconciledEconomy.totals.cleaning + reconciledEconomy.totals.maintenance + reconciledEconomy.totals.other) / 100)} />
                    <DetailRow label="Margine sui movimenti registrati" value={formatEuro(reconciledEconomy.totals.margin / 100)} />
                  </div>
                  <p className="mt-3 text-sm font-semibold">{reconciledEconomy.totals.verified} riconciliate · {reconciledEconomy.totals.unverified} da verificare · {reconciledEconomy.totals.missingCleaning} riconciliate senza costo pulizia registrato.</p>
                  <p className="mt-1 text-sm text-[#555]">Il margine non è utile fiscale né risultato netto completo: non include costi generali non registrati, imposte o movimenti di altre prenotazioni. Zero verificato non significa necessariamente zero incassato.</p>
                  <div className="mt-4 grid gap-3 md:grid-cols-2">
                    {reconciledEconomy.units.map(unit => <div key={unit.id} className="rounded-xl border border-[#e4d8c2] bg-white p-4">
                      <p className="font-bold">{unit.name}</p>
                      <p className="mt-1 text-sm">Ricavi confermati: {formatEuro(unit.revenue/100)}</p>
                      <p className="text-sm">Incassi verificati: {formatEuro(unit.received/100)} · Saldi: {formatEuro(unit.due/100)}</p>
                      <p className="text-sm">Costi registrati: {formatEuro(unit.recordedCosts/100)} · Margine parziale: {formatEuro(unit.margin/100)}</p>
                      <p className="text-xs text-[#555]">{unit.verified} verificate, {unit.unverified} da riconciliare</p>
                    </div>)}
                  </div>
                  <label className="mt-5 block text-sm font-semibold">Stato riconciliazione
                    <select className="ml-2 rounded-xl border border-[#d7c49f] bg-white p-2" value={reconciliationFilter} onChange={event => setReconciliationFilter(event.target.value)}>
                      <option value="all">Tutte</option><option value="pending">Da verificare</option><option value="verified">Verificate</option>
                    </select>
                  </label>
                  <div className="mt-3 space-y-2">
                    {reconciledEconomy.rows.filter(row => reconciliationFilter === "all" || (reconciliationFilter === "verified" ? row.state === "verified" : row.state !== "verified")).map(row => (
                      <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e4d8c2] bg-white p-3">
                        <div className="min-w-0">
                          <p className="font-semibold">{row.booking.guestName || "Prenotazione"} · {bookingUnitLabel(row.booking)}</p>
                          <p className="text-sm">{formatDate(row.booking.checkIn)} · {row.state === "verified" ? "Riconciliata" : row.state === "stale" ? "Dati cambiati: riconciliare nuovamente" : "Non riconciliata"}</p>
                          <p className="text-sm">{row.received === null ? "Incassi effettivi non verificati" : "Incassi netti: " + formatEuro(row.received/100)} · {row.due === null ? "Saldo non verificato / non applicabile" : "Saldo: " + formatEuro(row.due/100)}</p>
                        </div>
                        <SmallButton disabled={reconciliationBusy} onClick={() => reconcileBookingEconomy(row.booking)} className="bg-[#0a1d35] text-white">Riconcilia importi</SmallButton>
                      </div>
                    ))}
                  </div>
                </>}
              </div>
              <h3 className="mt-6 text-lg font-bold">Riepilogo operativo storico (importi stimati dallo stato pagamento)</h3>
              <div className="mt-6 grid gap-4 md:grid-cols-3">
                <StatCard title="Ricavi confermati" value={formatEuro(economyStats.confirmedRevenue)} icon={CreditCard} subtitle="Totale prenotazioni confermate" />
                <StatCard title="Incassato stimato" value={formatEuro(economyStats.collected)} icon={ShieldCheck} subtitle="Stima da stato pagamento, non riconciliata" />
                <StatCard title="Saldo stimato" value={formatEuro(economyStats.balanceDue)} icon={RefreshCcw} subtitle="Da verificare con gli incassi effettivi" />
                <StatCard title="Caparre stimate" value={formatEuro(economyStats.depositCollected)} icon={Lock} subtitle="Da stato pagamento e importo previsto" />
                <StatCard title="Notti vendute" value={economyStats.soldNights} icon={CalendarDays} subtitle="Solo prenotazioni confermate" />
                <StatCard title="Media/notte" value={formatEuro(economyStats.averageNight)} icon={Star} subtitle="Valore medio per notte" />
                <StatCard title="Da incassare" value={economyStats.openBalanceCount} icon={Mail} subtitle="Prenotazioni con saldo aperto" />
                <StatCard title="Urgenti" value={economyStats.urgentBalanceCount} icon={Wifi} subtitle="Check-in entro 7 giorni" />
              </div>

              <div className="mt-8 rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                  Controllo saldi
                </p>
                <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                  Prossimi importi da ricevere
                </h3>
                <p className="mt-2 text-sm leading-6 text-[#555]">
                  Qui vedi le prenotazioni con totale ancora non completamente saldato.
                </p>

                <div className="mt-4 grid gap-3 md:grid-cols-3">
                  <DetailRow label="Saldo aperto totale" value={formatEuro(economyStats.balanceDue)} />
                  <DetailRow label="Prenotazioni da incassare" value={economyStats.openBalanceCount} />
                  <DetailRow label="Urgenti entro 7 giorni" value={formatEuro(economyStats.urgentBalanceTotal)} />
                </div>

                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[950px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                        <th className="py-3">Arrivo</th>
                        <th className="py-3">Partenza</th>
                        <th className="py-3">Ospite</th>
                        <th className="py-3">Stato</th>
                        <th className="py-3">Pagamento</th>
                        <th className="py-3">Totale</th>
                        <th className="py-3">Incassato</th>
                        <th className="py-3">Da ricevere</th>
                        <th className="py-3">Priorità</th>
                        <th className="py-3">Azioni</th>
                      </tr>
                    </thead>

                    <tbody>
                      {economyStats.pendingPayments.length === 0 && (
                        <tr>
                          <td colSpan="10" className="py-8 text-center text-[#555]">
                            Nessun saldo aperto trovato.
                          </td>
                        </tr>
                      )}

                      {economyStats.pendingPayments.map((booking) => (
                        <tr key={booking.id} className="border-b border-[#f0e6d5]">
                          <td className="py-4">{formatDate(booking.checkIn)}</td>
                          <td className="py-4">{formatDate(booking.checkOut)}</td>
                          <td className="py-4 font-semibold">{booking.guestName || "-"}</td>
                          <td className="py-4">
                            <Pill className={getStatusClass(booking.status)}>
                              {getStatusLabel(booking.status)}
                            </Pill>
                          </td>
                          <td className="py-4">{getPaymentLabel(booking.paymentStatus)}</td>
                          <td className="py-4">{formatEuro(booking.totalPrice)}</td>
                          <td className="py-4">{formatEuro(booking.paidAmount)}</td>
                          <td className="py-4 font-bold text-[#0a1d35]">
                            {formatEuro(booking.balanceDue)}
                          </td>
                          <td className="py-4">
                            {booking.isUrgentBalance ? (
                              <Pill className="border-red-200 bg-red-50 text-red-900">
                                Urgente
                              </Pill>
                            ) : (
                              <Pill className="border-[#e4d8c2] bg-white text-[#0a1d35]">
                                Normale
                              </Pill>
                            )}
                          </td>
                          <td className="py-4">
                            <div className="flex flex-wrap gap-2">
                              <SmallButton
                                onClick={() => {
                                  setSelectedBookingId(booking.id);
                                  setActiveTab("calendar");
                                }}
                                className="bg-[#0a1d35] text-white"
                              >
                                Apri dettagli
                              </SmallButton>

                              <SmallButton
                                onClick={() =>
                                  setManualPaymentStatus(
                                    booking,
                                    "paid",
                                    "saldo_pagato_da_dashboard"
                                  )
                                }
                                className="bg-green-700 text-white"
                              >
                                Segna saldo pagato
                              </SmallButton>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
                  La dashboard usa i dati salvati nelle prenotazioni: totale, caparra e stato pagamento.
                  Non modifica nessuna prenotazione.
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "maintenance" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Manutenzione PMS
              </p>
              <h2 className="mt-2 font-serif text-3xl">Strumenti tecnici</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Area riservata ai controlli interni del PMS. Qui puoi pulire eventuali
                notti bloccate senza prenotazione o blocco attivo collegato.
              </p>

              <div className="mt-6 rounded-[1.5rem] border border-amber-200 bg-amber-50 p-5 text-amber-950">
                <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <h3 className="text-2xl font-bold">
                      Pulizia notti fantasma disattivata
                    </h3>
                    <p className="mt-2 leading-7">
                      Questa funzione tecnica è stata disattivata perché il sito usa
                      il piano Vercel Hobby, che permette al massimo 12 funzioni API.
                    </p>
                    <p className="mt-3 text-sm leading-6">
                      Restano attivi prenotazioni, calendario disponibilità, email di
                      conferma, email di annullamento, pagamenti, sincronizzazione e iCal.
                    </p>
                  </div>

                  <span className="inline-flex rounded-full border border-amber-300 bg-white px-5 py-3 text-sm font-bold text-amber-900">
                    Funzione non disponibile sul piano attuale
                  </span>
                </div>
              </div>
            </div>
          </section>
        )}        {activeTab === "visits" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Visite sito
              </p>
              <h2 className="mt-2 font-serif text-3xl">Chi visita il sito</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Qui vedi le visite registrate dal sito pubblico. L'IP non viene salvato in chiaro:
                viene mostrato solo mascherato.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-3">
                <div className="rounded-3xl border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm text-[#8a6a3d]">Record caricati</p>
                  <p className="mt-2 text-3xl font-black">{siteVisits.length}</p>
                </div>

                <div className="rounded-3xl border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm text-[#8a6a3d]">Telefono</p>
                  <p className="mt-2 text-3xl font-black">
                    {siteVisits.filter((visit) => visit.device === "telefono").length}
                  </p>
                </div>

                <div className="rounded-3xl border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm text-[#8a6a3d]">PC</p>
                  <p className="mt-2 text-3xl font-black">
                    {siteVisits.filter((visit) => visit.device === "pc").length}
                  </p>
                </div>
              </div>

              <div className="mt-8 overflow-x-auto rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                <h3 className="text-2xl font-bold text-[#0a1d35]">Ultime visite sito registrate</h3>

                <table className="mt-5 w-full min-w-[1000px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                      <th className="py-3">Quando</th>
                      <th className="py-3">Citta</th>
                      <th className="py-3">Paese</th>
                      <th className="py-3">Dispositivo</th>
                      <th className="py-3">Browser</th>
                      <th className="py-3">Provenienza</th>
                      <th className="py-3">IP mascherato</th>
                      <th className="py-3">Viste</th>
                    </tr>
                  </thead>

                  <tbody>
                    {siteVisits.length === 0 && (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-[#555]">
                          Nessuna visita ancora registrata. Apri il sito pubblico da telefono e poi aggiorna questa pagina.
                        </td>
                      </tr>
                    )}

                    {siteVisits.slice(0, 120).map((visit) => (
                      <tr key={visit.id} className="border-b border-[#f0e6d5] align-top">
                        <td className="py-4">{String(visit.hourKey || visit.dateKey || "-").replace("T", " ")}</td>
                        <td className="py-4">{visit.city || "-"}</td>
                        <td className="py-4">{visit.country || "-"}</td>
                        <td className="py-4">{visit.device || "-"}</td>
                        <td className="py-4">{visit.browser || "-"}</td>
                        <td className="py-4">{visit.referrerCategory || "diretto"}</td>
                        <td className="py-4">{visit.ipMasked || "-"}</td>
                        <td className="py-4 font-bold">{visit.timesSeen || 1}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="mt-5 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-900">
                  Questo registro non identifica il nome della persona se non compila una richiesta prenotazione.
                </div>
              </div>
            </div>
          </section>
        )}



        {activeTab === "logs" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Registro interno
              </p>
              <h2 className="mt-2 font-serif text-3xl">Storico azioni Admin</h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Qui trovi le ultime azioni importanti fatte in Admin: prenotazioni,
                pagamenti, cancellazioni, link Stripe e WelcoMate.
              </p>

              <button
                type="button"
                onClick={async () => {
                  clearMessages();
                  await addActivityLog("test_log", null, {
                    source: "manual_test",
                    unitId: selectedUnitId,
                  });
                  setMessage("Log di prova creato. Se non compare, fai CTRL+F5 o controlla Firestore.");
                }}
                className="mt-5 rounded-full bg-[#0a1d35] px-5 py-3 font-bold text-white"
              >
                Crea log di prova
              </button>

              <div className="mt-6 overflow-x-auto">
                <table className="w-full min-w-[950px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                      <th className="py-3">Data</th>
                      <th className="py-3">Admin</th>
                      <th className="py-3">Azione</th>
                      <th className="py-3">Ospite / Oggetto</th>
                      <th className="py-3">Date</th>
                      <th className="py-3">Dettagli</th>
                    </tr>
                  </thead>

                  <tbody>
                    {visibleActivityLogs.length === 0 && (
                      <tr>
                        <td colSpan="6" className="py-8 text-center text-[#555]">
                          Nessun log attivita trovato.
                        </td>
                      </tr>
                    )}

                    {visibleActivityLogs.map((log) => (
                      <tr key={log.id} className="border-b border-[#f0e6d5] align-top">
                        <td className="py-4">{formatDateTime(log.createdAt)}</td>
                        <td className="py-4">{log.adminEmail || "-"}</td>
                        <td className="py-4">
                          <Pill className="border-[#e4d8c2] bg-[#faf6ee] text-[#0a1d35]">
                            {String(log.action || "-").replaceAll("_", " ")}
                          </Pill>
                        </td>
                        <td className="py-4 font-semibold">
                          {log.guestName || log.bookingId || "-"}
                        </td>
                        <td className="py-4">
                          {log.checkIn || log.checkOut
                            ? `${formatDate(log.checkIn)} - ${formatDate(log.checkOut)}`
                            : "-"}
                        </td>
                        <td className="py-4 text-sm text-[#555]">
                          {log.details
                            ? Object.entries(log.details)
                                .map(([key, value]) => `${key}: ${String(value)}`)
                                .join(" · ")
                            : "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
                Questo registro è interno: serve per controllare le azioni operative
                fatte dal pannello Admin.
              </div>
            </div>
          </section>
        )}

        {activeTab === "dashboard" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                Dashboard operativa
              </p>
              <h2 className="mt-2 font-serif text-3xl">
                Cosa devo controllare oggi
              </h2>
              <p className="mt-3 max-w-3xl leading-7 text-[#555]">
                Vista semplice per usare il PMS senza cercare tra le schede:
                urgenze, attività future, saldi, WelcoMate e stato sincronizzazione calendari.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-4">
                <StatCard
                  title="Urgenze"
                  value={(controlsStats.urgentActionRows || []).length}
                  icon={Lock}
                  subtitle="Da controllare subito"
                />
                <StatCard
                  title="Futuri"
                  value={(controlsStats.futureActionRows || []).length}
                  icon={CalendarDays}
                  subtitle="Da tenere sotto controllo"
                />
                <StatCard
                  title="Saldi aperti"
                  value={formatEuro(controlsStats.openBalanceTotal)}
                  icon={CreditCard}
                  subtitle={controlsStats.openBalances.length + " prenotazioni"}
                />
                <StatCard
                  title="WelcoMate"
                  value={controlsStats.welcomateToSend.length}
                  icon={MessageCircle}
                  subtitle="Da inviare o controllare"
                />
                <StatCard
                  title="Pulizie"
                  value={preparationStats.notReadyRows.length}
                  icon={Wifi}
                  subtitle="Da fare"
                />
                <StatCard
                  title="Richieste"
                  value={controlsStats.requestsToConfirm.length}
                  icon={Mail}
                  subtitle="Da confermare"
                />
                <StatCard
                  title="Prenotazioni attive"
                  value={stats.active}
                  icon={ShieldCheck}
                  subtitle="Totale attive"
                />
                <StatCard
                  title="Pagate"
                  value={stats.paid}
                  icon={CreditCard}
                  subtitle="Incassate o caparra"
                />
                <StatCard
                  title="Sync automatica"
                  value={latestAutomaticSyncLog?.ok === false ? "Errore" : latestAutomaticSyncLog ? "OK" : "-"}
                  icon={Wifi}
                  subtitle={latestAutomaticSyncLog ? formatDateTime(latestAutomaticSyncLog.createdAt) : "Nessun log"}
                />
              </div>

              <div className="mt-8 grid gap-5 lg:grid-cols-2">
                <div className="rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                    Situazione
                  </p>
                  <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                    Riepilogo operativo
                  </h3>

                  <div className="mt-5 space-y-3">
                    {(controlsStats.urgentActionRows || []).length === 0 ? (
                      <div className="rounded-2xl border border-green-200 bg-green-50 p-4 text-green-900">
                        Nessuna urgenza immediata.
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-red-900">
                        Ci sono urgenze da controllare subito.
                      </div>
                    )}

                    {(controlsStats.futureActionRows || []).length > 0 && (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
                        Ci sono attività future da tenere sotto controllo.
                      </div>
                    )}

                    {preparationStats.notReadyRows.length > 0 && (
                      <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-red-900">
                        <div className="font-bold">
                          Pulizie da fare: {preparationStats.notReadyRows.length}
                        </div>
                        <div className="mt-2 space-y-1 text-sm">
                          {preparationStats.notReadyRows.slice(0, 4).map((booking) => (
                            <button
                              key={booking.id}
                              type="button"
                              onClick={() => openBookingFromDashboard(preparationStats.notReadyRows[0], "calendar")}
                              className="block text-left underline"
                            >
                              {formatDate(booking.checkOut)} · {booking.guestName || "Ospite"} · {getPreparationLabel(booking.preparationStatus)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="rounded-2xl border border-[#d7c49f] bg-white p-4">
                      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                        <div>
                          <div className="font-black text-[#0a1d35]">
                            Priorità pratiche di oggi
                          </div>
                          <div className="mt-1 text-sm leading-6 text-[#555]">
                            Qui vedi cosa aprire prima, senza interpretare tutti i numeri.
                          </div>
                        </div>

                        <Pill className="border-[#e4d8c2] bg-[#faf6ee] text-[#0a1d35]">
                          Operativo
                        </Pill>
                      </div>

                      <div className="mt-4 space-y-3">
                        {(
                          controlsStats.requestsToConfirm.length +
                          controlsStats.openBalances.length +
                          controlsStats.welcomateToSend.length +
                          preparationStats.notReadyRows.length +
                          controlsStats.futureActionRows.length
                        ) === 0 ? (
                          <div className="rounded-2xl border border-green-200 bg-green-50 p-4 text-green-900">
                            Tutto sotto controllo: nessuna azione pratica urgente.
                          </div>
                        ) : (
                          <>
                            {controlsStats.requestsToConfirm.length > 0 && (
                              <button
                                type="button"
                                onClick={() => openBookingFromDashboard(controlsStats.requestsToConfirm[0], "calendar")}
                                className="flex w-full items-center justify-between gap-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-left text-red-900"
                              >
                                <div>
                                  <div className="font-black">
                                    Confermare richieste
                                  </div>
                                  <div className="text-sm">
                                    {controlsStats.requestsToConfirm.length} prenotazioni da confermare.
                                  </div>
                                </div>
                                <span className="rounded-full bg-white px-4 py-2 text-sm font-black">
                                  Apri
                                </span>
                              </button>
                            )}

                            {controlsStats.openBalances.length > 0 && (
                              <button
                                type="button"
                                onClick={() => openBookingFromDashboard(controlsStats.openBalances[0], "calendar")}
                                className="flex w-full items-center justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left text-amber-900"
                              >
                                <div>
                                  <div className="font-black">
                                    Incassare saldi aperti
                                  </div>
                                  <div className="text-sm">
                                    {formatEuro(controlsStats.openBalanceTotal)} da controllare su {controlsStats.openBalances.length} prenotazioni.
                                  </div>
                                </div>
                                <span className="rounded-full bg-white px-4 py-2 text-sm font-black">
                                  Apri
                                </span>
                              </button>
                            )}

                            {controlsStats.welcomateToSend.length > 0 && (
                              <button
                                type="button"
                                onClick={() => openBookingFromDashboard(controlsStats.welcomateToSend[0], "calendar")}
                                className="flex w-full items-center justify-between gap-4 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-left text-blue-900"
                              >
                                <div>
                                  <div className="font-black">
                                    Controllare WelcoMate
                                  </div>
                                  <div className="text-sm">
                                    {controlsStats.welcomateToSend.length} schede ospite da inviare o verificare.
                                  </div>
                                </div>
                                <span className="rounded-full bg-white px-4 py-2 text-sm font-black">
                                  Apri
                                </span>
                              </button>
                            )}

                            {preparationStats.notReadyRows.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setActiveTab("preparation")}
                                className="flex w-full items-center justify-between gap-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-left text-red-900"
                              >
                                <div>
                                  <div className="font-black">
                                    Pulizie da fare
                                  </div>
                                  <div className="text-sm">
                                    {preparationStats.notReadyRows.length} pulizie non pronte.
                                  </div>
                                </div>
                                <span className="rounded-full bg-white px-4 py-2 text-sm font-black">
                                  Apri
                                </span>
                              </button>
                            )}

                            {controlsStats.futureActionRows.length > 0 && (
                              <button
                                type="button"
                                onClick={() => openBookingFromDashboard(controlsStats.futureActionRows[0], "calendar")}
                                className="flex w-full items-center justify-between gap-4 rounded-2xl border border-[#e4d8c2] bg-[#faf6ee] p-4 text-left text-[#0a1d35]"
                              >
                                <div>
                                  <div className="font-black">
                                    Attività future da seguire
                                  </div>
                                  <div className="text-sm">
                                    {controlsStats.futureActionRows.length} elementi da tenere sotto controllo.
                                  </div>
                                </div>
                                <span className="rounded-full bg-white px-4 py-2 text-sm font-black">
                                  Apri
                                </span>
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {latestAutomaticSyncLog ? (
                      <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-blue-900">
                        Ultima sync automatica: {formatDateTime(latestAutomaticSyncLog.createdAt)}
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
                        Nessun log di sync automatica trovato.
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-[1.5rem] border border-[#e4d8c2] bg-[#faf6ee] p-5">
                  <p className="text-sm uppercase tracking-[0.25em] text-[#9b6b25]">
                    Azioni rapide
                  </p>
                  <h3 className="mt-2 text-2xl font-bold text-[#0a1d35]">
                    Apri la sezione giusta
                  </h3>

                  <div className="mt-5 flex flex-wrap gap-3">
                    <SmallButton
                      onClick={() => setActiveTab("calendar")}
                      className="bg-[#0a1d35] px-5 py-3 text-white"
                    >
                      Prenotazioni
                    </SmallButton>
                    <SmallButton
                      onClick={() => setActiveTab("checks")}
                      className="bg-[#9b6b25] px-5 py-3 text-white"
                    >
                      Controlli
                    </SmallButton>
                    <SmallButton
                      onClick={() => setActiveTab("checkin")}
                      className="bg-green-700 px-5 py-3 text-white"
                    >
                      Check-in
                    </SmallButton>
                    <SmallButton
                      onClick={() => setActiveTab("preparation")}
                      className="bg-[#0a1d35] px-5 py-3 text-white"
                    >
                      Pulizie
                    </SmallButton>
                    <SmallButton
                      onClick={() => setActiveTab("economy")}
                      className="bg-green-700 px-5 py-3 text-white"
                    >
                      Economia
                    </SmallButton>
                    <SmallButton
                      onClick={() => setActiveTab("settings")}
                      className="bg-[#9b6b25] px-5 py-3 text-white"
                    >
                      Sync calendari
                    </SmallButton>
                  </div>

                  <div className="mt-5 rounded-2xl border border-[#e4d8c2] bg-white p-4 text-sm leading-6 text-[#555]">
                    La Dashboard non modifica nulla. Serve solo per vedere subito cosa richiede attenzione.
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "calendar" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                <div>
                  <h2 className="font-serif text-3xl">Prenotazioni e blocchi</h2>
                  <p className="mt-2 text-[#555]">
                    Gestisci richieste dal sito, conferme, pagamenti, WhatsApp e
                    link WelcoMate.
                  </p>
                </div>

                <div className="flex flex-wrap gap-3">
                  <div className="relative">
                    <Search
                      size={18}
                      className="absolute left-4 top-1/2 -translate-y-1/2 text-[#9b6b25]"
                    />
                    <input
                      value={bookingSearch}
                      onChange={(event) => setBookingSearch(event.target.value)}
                      placeholder="Cerca ospite, alloggio, data..."
                      className="w-full min-w-[260px] rounded-full border border-[#d7c49f] bg-[#faf6ee] py-3 pl-11 pr-4 outline-none"
                    />
                  </div>

                  <select
                    value={statusFilter}
                    onChange={(event) => setStatusFilter(event.target.value)}
                    className="rounded-full border border-[#d7c49f] bg-[#faf6ee] px-4 py-3 font-semibold"
                  >
                    <option value="active">Solo attive</option>
                    <option value="all">Tutte</option>
                    {statusOptions.map((status) => (
                      <option key={status.value} value={status.value}>
                        {status.label}
                      </option>
                    ))}
                  </select>

                  <select
                    value={sourceFilter}
                    onChange={(event) => setSourceFilter(event.target.value)}
                    className="rounded-full border border-[#d7c49f] bg-[#faf6ee] px-4 py-3 font-semibold"
                  >
                    <option value="all">Tutte le origini</option>
                    {sourceOptions.map((source) => (
                      <option key={source.value} value={source.value}>
                        {source.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mt-6 overflow-x-auto">
                <table className="pms-bookings-table w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#e4d8c2] text-sm uppercase tracking-[0.15em] text-[#9b6b25]">
                      <th className="py-3">Alloggio</th>
                      <th className="py-3">Arrivo</th>
                      <th className="py-3">Partenza</th>
                      <th className="py-3">Notti</th>
                      <th className="py-3">Ospite</th>
                      <th className="py-3">Telefono</th>
                      <th className="py-3">Origine</th>
                      <th className="py-3">Stato</th>
                      <th className="py-3">WelcoMate</th>
                      <th className="py-3">Pagamento</th>
                      <th className="py-3">Prezzo</th>
                      <th className="py-3">Azioni</th>
                    </tr>
                  </thead>

                  <tbody>
                    {filteredBookings.length === 0 && (
                      <tr>
                        <td colSpan="12" className="py-8 text-center text-[#555]">
                          Nessuna prenotazione trovata.
                        </td>
                      </tr>
                    )}

                    {filteredBookings.map((booking) => {
                      const whatsappNumber = normalizePhoneForWhatsApp(
                        booking.guestPhone
                      );
                      const isPending = ["pending_direct", "pending"].includes(
                        booking.status
                      );

                      return (
                        <tr key={booking.id} className="border-b border-[#f0e6d5]">
                          <td className="py-4 font-black text-[#0a1d35]">
                            <span className="inline-flex rounded-xl border border-[#d7c49f] bg-[#faf6ee] px-3 py-2 font-extrabold">
                              {bookingUnitLabel(booking)}
                            </span>
                          </td>
                          <td className="py-4">{formatDate(booking.checkIn)}</td>
                          <td className="py-4">{formatDate(booking.checkOut)}</td>
                          <td className="py-4">
                            {getNightsCount(booking.checkIn, booking.checkOut)}
                          </td>
                          <td className="py-4 font-semibold">
                            {booking.guestName || "-"}
                          </td>
                          <td className="py-4">{booking.guestPhone || "-"}</td>
                          <td className="py-4">{getSourceLabel(booking.source)}</td>
                          <td className="py-4">
                            <Pill className={getStatusClass(booking.status)}>
                              {getStatusLabel(booking.status)}
                            </Pill>
                          </td>
                          <td className="py-4">
                            <Pill className={getWelcomateClass(booking.welcomateStatus)}>
                              {getWelcomateLabel(booking.welcomateStatus)}
                            </Pill>
                          </td>
                          <td className="py-4">
                            {getPaymentLabel(booking.paymentStatus)}
                          </td>
                          <td className="py-4">{formatEuro(booking.totalPrice)}</td>
                          <td className="py-4">
                            <div className="pms-booking-actions flex flex-wrap gap-2">
                              <SmallButton
                                onClick={() => {
                                  setSelectedBookingId(booking.id);
                                  setActiveTab("calendar");
                                }}
                                className="bg-[#0a1d35] text-white"
                              >
                                Dettagli
                              </SmallButton>

                              {canConfirmManualBlock(booking) && (
                                <SmallButton onClick={() => convertManualBlock(booking)} disabled={bookingDetailSaving} className="bg-green-700 text-white">Conferma blocco</SmallButton>
                              )}
                              {isPending && (
                                <SmallButton
                                  onClick={() => confirmBooking(booking)}
                                  className="bg-green-700 text-white"
                                >
                                  Conferma
                                </SmallButton>
                              )}

                              {whatsappNumber && (
                                <a
                                  href={`https://wa.me/${whatsappNumber}?text=${buildWhatsAppMessage(
                                    booking,
                                    settings
                                  )}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="rounded-full bg-green-600 px-4 py-2 text-sm font-bold text-white"
                                >
                                  WhatsApp
                                </a>
                              )}

                              {booking.status !== "cancelled" && (
                                <SmallButton
                                  onClick={() => cancelBooking(booking)}
                                  className="bg-[#f5c84b] text-[#0a1d35]"
                                >
                                  Annulla
                                </SmallButton>
                              )}

                              <SmallButton
                                onClick={() => deleteBookingForever(booking)}
                                className="bg-red-900 text-white"
                              >
                                Elimina
                              </SmallButton>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {selectedBooking && (
              <div id="planner-booking-detail" className="scroll-mt-32 rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
                <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                  <div>
                    <p className="text-sm uppercase tracking-[0.3em] text-[#9b6b25]">
                      Dettaglio prenotazione
                    </p>
                    <h3 className="mt-2 font-serif text-3xl">
                      {selectedBooking.guestName || "Prenotazione"}
                    </h3>
                    <p className="mt-3 rounded-xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-3 text-base font-bold text-[#0a1d35]">
                      Alloggio: {bookingUnitLabel(selectedBooking)}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Pill className={getStatusClass(selectedBooking.status)}>
                        {getStatusLabel(selectedBooking.status)}
                      </Pill>
                      <Pill className="border-[#e4d8c2] bg-[#faf6ee] text-[#0a1d35]">
                        {getSourceLabel(selectedBooking.source)}
                      </Pill>
                      <Pill className="border-[#e4d8c2] bg-[#faf6ee] text-[#0a1d35]">
                        {getPaymentLabel(selectedBooking.paymentStatus)}
                      </Pill>
                      <Pill className={getWelcomateClass(selectedBooking.welcomateStatus)}>
                        WelcoMate: {getWelcomateLabel(selectedBooking.welcomateStatus)}
                      </Pill>
                    </div>
                  </div>

                  <button
                    onClick={() => setSelectedBookingId("")}
                    className="rounded-full border border-[#0a1d35] px-5 py-3 font-bold"
                  >
                    Chiudi dettagli
                  </button>
                </div>

                <div className="mt-6 rounded-[1.5rem] border border-[#d7c49f] bg-[#faf6ee] p-5">
                  <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div>
                      <p className="text-sm font-bold uppercase tracking-[0.22em] text-[#9b6b25]">
                        Cosa manca per questa prenotazione?
                      </p>
                      <h3 className="mt-2 text-2xl font-black text-[#0a1d35]">
                        Controllo rapido
                      </h3>
                    </div>

                    <Pill className="border-[#e4d8c2] bg-white text-[#0a1d35]">
                      Operativo
                    </Pill>
                  </div>

                  <div className="mt-5 grid gap-3 md:grid-cols-2">
                    {selectedBooking.paymentStatus !== "paid" && (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
                        <div className="font-black">Pagamento da controllare</div>
                        <div className="mt-1 text-sm leading-6">
                          Stato attuale: {getPaymentLabel(selectedBooking.paymentStatus)}.
                          Totale prenotazione: {formatEuro(selectedBooking.totalPrice)}.
                        </div>
                        <button
                          type="button"
                          onClick={() => scrollToBookingSection("booking-section-payment")}
                          className="mt-3 rounded-full bg-white px-4 py-2 text-sm font-black text-amber-900 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md active:scale-95"
                        >
                          Vai al pagamento
                        </button>
                      </div>
                    )}

                    {selectedBooking.status !== "cancelled" &&
                      selectedBooking.status !== "pending" &&
                      selectedBooking.status !== "blocked" &&
                      !selectedBooking.confirmationEmailSent && (
                      <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-red-900">
                        <div className="font-black">Email conferma non inviata</div>
                        <div className="mt-1 text-sm leading-6">
                          Controlla il riquadro Email ospite e invia la conferma.
                        </div>
                        <button
                          type="button"
                          onClick={() => scrollToBookingSection("booking-section-email")}
                          className="mt-3 rounded-full bg-white px-4 py-2 text-sm font-black text-red-900 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md active:scale-95"
                        >
                          Vai alle email
                        </button>
                      </div>
                    )}

                    {selectedBooking.status === "cancelled" && !selectedBooking.cancellationEmailSent && (
                      <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-red-900">
                        <div className="font-black">Email annullamento non inviata</div>
                        <div className="mt-1 text-sm leading-6">
                          Controlla il riquadro Email ospite e invia l’annullamento.
                        </div>
                      </div>
                    )}

                    {selectedBooking.status !== "cancelled" && selectedBooking.welcomateStatus !== "completed" && (
                      <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-blue-900">
                        <div className="font-black">WelcoMate da controllare</div>
                        <div className="mt-1 text-sm leading-6">
                          Stato attuale: {getWelcomateLabel(selectedBooking.welcomateStatus)}.
                        </div>
                        <button
                          type="button"
                          onClick={() => scrollToBookingSection("booking-section-welcomate")}
                          className="mt-3 rounded-full bg-white px-4 py-2 text-sm font-black text-blue-900 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md active:scale-95"
                        >
                          Vai a WelcoMate
                        </button>
                      </div>
                    )}

                    {selectedBooking.status !== "cancelled" && selectedBooking.preparationStatus !== "ready" && (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
                        <div className="font-black">Pulizia / preparazione da fare</div>
                        <div className="mt-1 text-sm leading-6">
                          Stato attuale: {getPreparationLabel(selectedBooking.preparationStatus)}.
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedBookingId(selectedBooking.id);
                            setActiveTab("preparation");
                          }}
                          className="mt-3 rounded-full bg-white px-4 py-2 text-sm font-black text-amber-900 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md active:scale-95"
                        >
                          Vai a pulizie
                        </button>
                      </div>
                    )}

                    {selectedBooking.paymentStatus === "paid" &&
                      (selectedBooking.status !== "confirmed" || selectedBooking.confirmationEmailSent) &&
                      (selectedBooking.status !== "cancelled" || selectedBooking.cancellationEmailSent) &&
                      (selectedBooking.status === "cancelled" || selectedBooking.welcomateStatus === "completed") &&
                      (selectedBooking.status === "cancelled" || selectedBooking.preparationStatus === "ready") && (
                        <div className="rounded-2xl border border-green-200 bg-green-50 p-4 text-green-900 md:col-span-2">
                          <div className="font-black">Tutto sotto controllo</div>
                          <div className="mt-1 text-sm leading-6">
                            Non risultano azioni operative mancanti per questa prenotazione.
                          </div>
                        </div>
                      )}
                  </div>
                </div>

                <div className="mt-6 grid gap-4 md:grid-cols-4">
                  <DetailRow label="Arrivo" value={formatDate(selectedBooking.checkIn)} />
                  <DetailRow label="Partenza" value={formatDate(selectedBooking.checkOut)} />
                  <DetailRow
                    label="Notti"
                    value={getNightsCount(selectedBooking.checkIn, selectedBooking.checkOut)}
                  />
                  <DetailRow label="Ospiti" value={selectedBooking.guests ?? "-"} />
                  <DetailRow label="Email" value={selectedBooking.guestEmail || "-"} />
                  <DetailRow label="Telefono" value={selectedBooking.guestPhone || "-"} />
                  <DetailRow label="WelcoMate" value={getWelcomateLabel(selectedBooking.welcomateStatus)} />
                  <DetailRow label="Invio WelcoMate" value={formatDateTime(selectedBooking.welcomateSentAt)} />
                  <DetailRow label="Creata" value={formatDateTime(selectedBooking.createdAt)} />
                  <DetailRow label="Aggiornata" value={formatDateTime(selectedBooking.updatedAt)} />
                  <DetailRow
                    label="Consenso privacy"
                    value={
                      selectedBooking.privacyAccepted && selectedBooking.termsAccepted
                        ? "Accettato"
                        : "Non registrato"
                    }
                  />
                  <DetailRow
                    label="Data consenso"
                    value={formatDateTime(selectedBooking.legalAcceptedAt)}
                  />
                  {selectedBooking.status === "pending_direct" && (
                    <DetailRow
                      label="Scadenza blocco richiesta"
                      value={formatDateTime(selectedBooking.expiresAt)}
                    />
                  )}
                </div>



                <div className="mt-5 grid gap-4 md:grid-cols-2">
                  <div className="rounded-[1.5rem] border border-[#d7c49f] bg-[#faf6ee] p-5">
                    <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#9b6b25]">
                      <span id="booking-section-email" className="scroll-mt-28">Email conferma ospite</span>
                    </p>
                    <p className="mt-2 text-xl font-bold text-[#0a1d35]">
                      {selectedBooking.confirmationEmailSent
                        ? "Inviata"
                        : selectedBooking.confirmationEmail?.attemptedAt ||
                            selectedBooking.confirmationEmail?.error
                          ? "Non inviata"
                          : "Non ancora inviata"}
                    </p>
                    <div className="mt-3 space-y-2 text-sm leading-6 text-[#555]">
                      <p>
                        <strong>A:</strong>{" "}
                        {selectedBooking.confirmationEmail?.to ||
                          selectedBooking.confirmationEmail?.guestEmail ||
                          selectedBooking.guestEmail ||
                          "-"}
                      </p>
                      <p>
                        <strong>Data:</strong>{" "}
                        {formatDateTime(
                          selectedBooking.confirmationEmailSentAt ||
                            selectedBooking.confirmationEmail?.sentAt ||
                            selectedBooking.confirmationEmail?.attemptedAt
                        )}
                      </p>
                      {!selectedBooking.confirmationEmailSent &&
                        (selectedBooking.confirmationEmailLastError ||
                          selectedBooking.confirmationEmail?.error ||
                          selectedBooking.confirmationEmail?.reason) && (
                          <p className="rounded-2xl bg-white px-3 py-2 text-amber-800">
                            <strong>Nota:</strong>{" "}
                            {selectedBooking.confirmationEmailLastError ||
                              selectedBooking.confirmationEmail?.error ||
                              selectedBooking.confirmationEmail?.reason}
                          </p>
                        )}
                    </div>
                    <div className="mt-4 flex flex-wrap gap-3">
                      <button
                        type="button"
                        onClick={() => resendConfirmationEmail(selectedBooking)}
                        disabled={
                          !selectedBooking?.guestEmail ||
                          selectedBooking?.status === "cancelled" ||
                          selectedBooking?.status === "blocked"
                        }
                        className="rounded-full bg-[#0a1d35] px-4 py-3 text-sm font-bold text-white transition hover:bg-[#132f52] disabled:opacity-50"
                      >
                        {selectedBooking.confirmationEmailSent
                          ? "Reinvia email conferma"
                          : "Invia email conferma"}
                      </button>
                    </div>

                  </div>

                  <div className="rounded-[1.5rem] border border-[#d7c49f] bg-[#faf6ee] p-5">
                    <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#9b6b25]">
                      Email annullamento ospite
                    </p>
                    <p className="mt-2 text-xl font-bold text-[#0a1d35]">
                      {selectedBooking.cancellationEmailSent
                        ? "Inviata"
                        : selectedBooking.cancellationEmail?.attemptedAt ||
                            selectedBooking.cancellationEmail?.error
                          ? "Non inviata"
                          : "Non ancora inviata"}
                    </p>
                    <div className="mt-3 space-y-2 text-sm leading-6 text-[#555]">
                      <p>
                        <strong>A:</strong>{" "}
                        {selectedBooking.cancellationEmail?.to ||
                          selectedBooking.cancellationEmail?.guestEmail ||
                          selectedBooking.guestEmail ||
                          "-"}
                      </p>
                      <p>
                        <strong>Data:</strong>{" "}
                        {formatDateTime(
                          selectedBooking.cancellationEmailSentAt ||
                            selectedBooking.cancellationEmail?.sentAt ||
                            selectedBooking.cancellationEmail?.attemptedAt
                        )}
                      </p>
                      {selectedBooking.cancellationEmail?.reason && (
                        <p>
                          <strong>Motivo:</strong>{" "}
                          {selectedBooking.cancellationEmail.reason}
                        </p>
                      )}
                      {!selectedBooking.cancellationEmailSent &&
                        (selectedBooking.cancellationEmailLastError ||
                          selectedBooking.cancellationEmail?.error) && (
                          <p className="rounded-2xl bg-white px-3 py-2 text-amber-800">
                            <strong>Nota:</strong>{" "}
                            {selectedBooking.cancellationEmailLastError ||
                              selectedBooking.cancellationEmail?.error}
                          </p>
                        )}
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => resendCancellationEmail(selectedBooking)}
                        disabled={
                          selectedBooking?.status !== "cancelled" ||
                          !selectedBooking?.guestEmail
                        }
                        className="rounded-full bg-red-700 px-4 py-3 text-sm font-bold text-white transition hover:bg-red-800 disabled:opacity-50"
                      >
                        {selectedBooking.cancellationEmailSent
                          ? "Reinvia email annullamento"
                          : "Invia email annullamento"}
                      </button>

                      {selectedBooking?.status !== "cancelled" && (
                        <span className="text-xs font-semibold text-[#777]">
                          Disponibile solo dopo annullamento prenotazione
                        </span>
                      )}
                    </div>

                  </div>
                </div>

                <div className="mt-6 rounded-[1.5rem] border border-[#d7c49f] bg-[#faf6ee] p-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0">
                      <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#9b6b25]">
                        <span id="booking-section-payment" className="scroll-mt-28">Pagamento online Stripe</span>
                      </p>
                      <p className="mt-2 text-sm leading-6 text-[#555]">
                        Crea un link pagamento sicuro con Stripe per caparra o saldo da pagare.
                      </p>

                      <div className="mt-3 grid gap-3 md:grid-cols-3">
                        <DetailRow label="Stato pagamento" value={getPaymentLabel(selectedBooking.paymentStatus)} />
                        <DetailRow label="Caparra" value={formatEuro(selectedBooking.depositAmount)} />
                        <DetailRow label="Totale" value={formatEuro(selectedBooking.totalPrice)} />
                        <DetailRow
                          label={selectedBooking.paymentStatus === "paid" ? "Saldo finale pagato" : selectedBooking.paymentStatus === "deposit_paid" ? "Saldo da pagare" : "Saldo dopo caparra"}
                          value={formatEuro(
                            Math.max(
                              Number(selectedBooking.totalPrice || 0) -
                                Number(selectedBooking.depositAmount || 0),
                              0
                            )
                          )}
                        />
                      </div>

                      {selectedBooking.paymentCheckoutUrl && (
                        <p className="mt-3 break-all rounded-2xl bg-white px-4 py-3 text-sm font-semibold text-[#0a1d35]">
                          {formatStripeLinkPreview(selectedBooking.paymentCheckoutUrl)}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-3">
                      <SmallButton
                        onClick={() => createStripePaymentLink(selectedBooking, "deposit")}
                        className="bg-[#0a1d35] px-5 py-3 text-white"
                      >
                        Crea link caparra
                      </SmallButton>

                      <SmallButton
                        onClick={() => createStripePaymentLink(selectedBooking, "balance")}
                        className="bg-green-700 px-5 py-3 text-white"
                      >
                        Crea link saldo da pagare
                      </SmallButton>

                      {selectedBooking.paymentCheckoutUrl && (
                        <SmallButton
                          onClick={() =>
                            copyText(
                              selectedBooking.paymentCheckoutUrl,
                              "Ultimo link pagamento copiato negli appunti."
                            )
                          }
                          className="bg-[#9b6b25] px-5 py-3 text-white"
                        >
                          Copia link
                        </SmallButton>
                      )}

                      {selectedBooking.paymentCheckoutUrl && (
                        <a
                          href={selectedBooking.paymentCheckoutUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2 rounded-full border border-[#0a1d35] bg-white px-5 py-3 text-sm font-bold text-[#0a1d35]"
                        >
                          Apri link
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-6 rounded-[1.5rem] border border-[#d7c49f] bg-[#faf6ee] p-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0">
                      <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#9b6b25]">
                        <span id="booking-section-welcomate" className="scroll-mt-28">Link WelcoMate da inviare all'ospite</span>
                      </p>
                      <p className="mt-2 break-all rounded-2xl bg-white px-4 py-3 text-sm font-semibold text-[#0a1d35]">
                        {settings?.welcomateUrl || defaultSettings.welcomateUrl}
                      </p>
                      <p className="mt-2 text-sm text-[#555]">
                        Questo e il link dati ospiti che puoi copiare, aprire o mandare direttamente su WhatsApp/email.
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-3">
                      <SmallButton
                        onClick={() =>
                          copyText(
                            settings?.welcomateUrl || defaultSettings.welcomateUrl,
                            "Link WelcoMate copiato negli appunti."
                          )
                        }
                        className="bg-[#0a1d35] px-5 py-3 text-white"
                      >
                        <Copy size={16} />
                        Copia link
                      </SmallButton>

                      <a
                        href={settings?.welcomateUrl || defaultSettings.welcomateUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 rounded-full border border-[#0a1d35] bg-white px-5 py-3 text-sm font-bold text-[#0a1d35]"
                      >
                        Apri link
                      </a>

                      {selectedBooking.guestPhone && (
                        <a
                          href={`https://wa.me/${normalizePhoneForWhatsApp(
                            selectedBooking.guestPhone
                          )}?text=${encodeURIComponent(
                            buildWelcomateText(selectedBooking, settings)
                          )}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2 rounded-full bg-green-600 px-5 py-3 text-sm font-bold text-white"
                        >
                          <MessageCircle size={16} />
                          Invia su WhatsApp
                        </a>
                      )}
                    </div>
                  </div>
                </div>


                <div className="mt-6 rounded-[1.5rem] border border-[#d7c49f] bg-[#faf6ee] p-5">
                  <div className="flex flex-col gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#9b6b25]">
                        <span id="booking-section-access" className="scroll-mt-28">Ingresso ospite / cassetta chiavi</span>
                      </p>
                      <p className="mt-2 text-sm leading-6 text-[#555]">
                        Messaggio automatico con nome ospite, date, alloggio e Wi-Fi gi? presi dal PMS. Il codice non viene salvato: lo inserisci solo al momento dell'invio.
                      </p>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                      <FormField label="Combinazione da inviare ora">
                        <input
                          value={accessForm.code}
                          onChange={(event) =>
                            setAccessForm({ ...accessForm, code: event.target.value })
                          }
                          placeholder="Esempio 1234"
                          className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4 text-lg font-black tracking-[0.2em]"
                        />
                      </FormField>

                      <FormField label="Indirizzo">
                        <input
                          value={accessForm.address}
                          onChange={(event) =>
                            setAccessForm({ ...accessForm, address: event.target.value })
                          }
                          className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                        />
                      </FormField>

                      <FormField label="Dove si trova la cassetta">
                        <textarea
                          value={accessForm.location}
                          onChange={(event) =>
                            setAccessForm({ ...accessForm, location: event.target.value })
                          }
                          className="min-h-24 w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                        />
                      </FormField>

                      <FormField label="Nota finale">
                        <textarea
                          value={accessForm.note}
                          onChange={(event) =>
                            setAccessForm({ ...accessForm, note: event.target.value })
                          }
                          className="min-h-24 w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                        />
                      </FormField>
                    </div>

                    <div className="whitespace-pre-wrap rounded-2xl bg-white px-4 py-4 text-sm font-semibold leading-7 text-[#0a1d35]">
                      {accessInstructionsText}
                    </div>

                    <div className="flex flex-wrap gap-3">
                      <SmallButton
                        onClick={() =>
                          copyText(
                            accessInstructionsText,
                            "Istruzioni ingresso copiate negli appunti."
                          )
                        }
                        className="bg-[#0a1d35] px-5 py-3 text-white"
                      >
                        <Copy size={16} />
                        Copia istruzioni
                      </SmallButton>

                      {selectedBooking.guestPhone && (
                        <a
                          href={`https://wa.me/${normalizePhoneForWhatsApp(
                            selectedBooking.guestPhone
                          )}?text=${encodeURIComponent(accessInstructionsText)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2 rounded-full bg-green-600 px-5 py-3 text-sm font-bold text-white"
                        >
                          <MessageCircle size={16} />
                          WhatsApp ingresso
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                <form
                  onSubmit={saveBookingDetails}
                  onInvalidCapture={(event) => {
                    const text = event.target.validationMessage || "Controlla i campi evidenziati.";
                    setBookingDetailFeedback({ bookingId: selectedBookingId, kind: "error", text });
                  }}
                  aria-busy={bookingDetailSaving}
                  className="mt-6 grid gap-4 md:grid-cols-2"
                >
                  <FormField label="Nome ospite">
                    <input
                      value={detailForm.guestName}
                      onChange={(event) =>
                        setDetailForm({ ...detailForm, guestName: event.target.value })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Telefono">
                    <input
                      value={detailForm.guestPhone}
                      onChange={(event) =>
                        setDetailForm({ ...detailForm, guestPhone: event.target.value })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Email">
                    <input
                      type="email"
                      value={detailForm.guestEmail}
                      onChange={(event) =>
                        setDetailForm({ ...detailForm, guestEmail: event.target.value })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Arrivo">
                    <input
                      type="date"
                      value={detailForm.checkIn}
                      onChange={(event) =>
                        setDetailForm({ ...detailForm, checkIn: event.target.value })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Partenza">
                    <input
                      type="date"
                      value={detailForm.checkOut}
                      onChange={(event) =>
                        setDetailForm({ ...detailForm, checkOut: event.target.value })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Stato pagamento">
                    <select
                      value={detailForm.paymentStatus}
                      onChange={(event) =>
                        setDetailForm({
                          ...detailForm,
                          paymentStatus: event.target.value,
                        })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    >
                      {paymentOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </FormField>

                  <FormField label="Check-in WelcoMate">
                    <select
                      value={detailForm.welcomateStatus}
                      onChange={(event) =>
                        setDetailForm({
                          ...detailForm,
                          welcomateStatus: event.target.value,
                        })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    >
                      {welcomateOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </FormField>

                  <FormField label="Prezzo totale">
                    <input
                      type="number"
                      step="0.01"
                      value={detailForm.totalPrice}
                      onChange={(event) =>
                        setDetailForm({ ...detailForm, totalPrice: event.target.value })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Caparra">
                    <input
                      type="number"
                      step="0.01"
                      value={detailForm.depositAmount}
                      onChange={(event) =>
                        setDetailForm({
                          ...detailForm,
                          depositAmount: event.target.value,
                        })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Note ospite">
                    <textarea
                      value={detailForm.notes}
                      onChange={(event) =>
                        setDetailForm({ ...detailForm, notes: event.target.value })
                      }
                      className="min-h-28 w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <FormField label="Note interne">
                    <textarea
                      value={detailForm.internalNotes}
                      onChange={(event) =>
                        setDetailForm({
                          ...detailForm,
                          internalNotes: event.target.value,
                        })
                      }
                      className="min-h-28 w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                  </FormField>

                  <div className="flex flex-wrap gap-3 md:col-span-2">
                    <button
                      type="submit"
                      disabled={bookingDetailSaving}
                      className="inline-flex items-center gap-2 rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white disabled:cursor-wait disabled:opacity-60"
                    >
                      <Save size={18} />
                      {bookingDetailSaving ? "Salvataggio..." : "Salva dettagli"}
                    </button>
                    {bookingDetailFeedback?.bookingId === selectedBookingId && (
                      <div
                        role={bookingDetailFeedback.kind === "error" ? "alert" : "status"}
                        aria-live={bookingDetailFeedback.kind === "error" ? "assertive" : "polite"}
                        className={`basis-full rounded-2xl border p-4 text-sm font-semibold ${
                          bookingDetailFeedback.kind === "error"
                            ? "border-red-200 bg-red-50 text-red-900"
                            : bookingDetailFeedback.kind === "success"
                              ? "border-green-200 bg-green-50 text-green-900"
                              : "border-[#d7c49f] bg-[#faf6ee] text-[#0a1d35]"
                        }`}
                      >
                        {bookingDetailFeedback.text}
                      </div>
                    )}

                    {canConfirmManualBlock(selectedBooking) && (
                      <div className="basis-full rounded-xl border border-[#d7c49f] bg-[#faf6ee] p-3">
                        <p className="mb-2 text-sm">Salva prima nome, prezzo e altri dettagli dell'ospite. Poi conferma il blocco: nessuna notte sarà liberata.</p>
                        <SmallButton disabled={bookingDetailSaving} onClick={() => convertManualBlock(selectedBooking)} className="bg-green-700 px-6 py-4 text-white">Trasforma in prenotazione confermata</SmallButton>
                      </div>
                    )}
                    {["pending_direct", "pending"].includes(selectedBooking.status) && (
                      <SmallButton
                        onClick={() => confirmBooking(selectedBooking)}
                        className="bg-green-700 px-6 py-4 text-white"
                      >
                        Conferma richiesta
                      </SmallButton>
                    )}

                    <SmallButton
                      onClick={() =>
                        setManualPaymentStatus(
                          selectedBooking,
                          "deposit_paid",
                          "caparra_incassata"
                        )
                      }
                      className="bg-[#f5c84b] px-6 py-4 text-[#0a1d35]"
                    >
                      Segna caparra incassata
                    </SmallButton>

                    <SmallButton
                      onClick={() =>
                        setManualPaymentStatus(
                          selectedBooking,
                          "paid",
                          "saldo_pagato"
                        )
                      }
                      className="bg-green-700 px-6 py-4 text-white"
                    >
                      Segna saldo pagato
                    </SmallButton>

                    <SmallButton
                      onClick={() =>
                        setManualPaymentStatus(
                          selectedBooking,
                          "unpaid",
                          "non_pagato"
                        )
                      }
                      className="bg-white px-6 py-4 text-[#0a1d35] border border-[#0a1d35]"
                    >
                      Segna non pagato
                    </SmallButton>

                    <SmallButton
                      onClick={() => copyWelcomateAndMarkSent(selectedBooking)}
                      className="bg-[#9b6b25] px-6 py-4 text-white"
                    >
                      Copia WelcoMate
                    </SmallButton>

                    <SmallButton
                      onClick={() => setWelcomateStatus(selectedBooking, "completed")}
                      className="bg-green-700 px-6 py-4 text-white"
                    >
                      WelcoMate compilato
                    </SmallButton>

                    <SmallButton
                      onClick={() => setWelcomateStatus(selectedBooking, "missing")}
                      className="bg-red-800 px-6 py-4 text-white"
                    >
                      Mancano dati
                    </SmallButton>

                    {selectedBooking.guestPhone && (
                      <a
                        href={`https://wa.me/${normalizePhoneForWhatsApp(
                          selectedBooking.guestPhone
                        )}?text=${encodeURIComponent(
                          buildWelcomateText(selectedBooking, settings)
                        )}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 rounded-full bg-green-600 px-6 py-4 font-bold text-white"
                      >
                        <MessageCircle size={18} />
                        Apri WhatsApp
                      </a>
                    )}

                    {selectedBooking.guestEmail && (
                      <a
                        href={`mailto:${selectedBooking.guestEmail}?subject=Gelone Lungomare - richiesta prenotazione&body=${encodeURIComponent(
                          buildWelcomateText(selectedBooking, settings)
                        )}`}
                        className="inline-flex items-center gap-2 rounded-full border border-[#0a1d35] px-6 py-4 font-bold text-[#0a1d35]"
                      >
                        <Mail size={18} />
                        Email ospite
                      </a>
                    )}
                  </div>
                </form>
              </div>
            )}
          </section>
        )}

        {activeTab === "new" && (
          <section className="mt-8 rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
            <h2 className="font-serif text-3xl">Nuova prenotazione</h2>
            <p className="mt-2 text-[#555]">
              Inserisci manualmente una prenotazione già confermata, oppure una
              richiesta ricevuta fuori dal sito.
            </p>

            <form onSubmit={createBooking} className="mt-6 grid gap-4 md:grid-cols-2">
              <FormField label="Nome ospite">
                <input
                  value={newBooking.guestName}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, guestName: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Telefono">
                <input
                  value={newBooking.guestPhone}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, guestPhone: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Email">
                <input
                  type="email"
                  value={newBooking.guestEmail}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, guestEmail: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Ospiti">
                <input
                  type="number"
                  min="1"
                  max={selectedUnit.maxGuests}
                  value={newBooking.guests}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, guests: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Arrivo">
                <input
                  type="date"
                  value={newBooking.checkIn}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, checkIn: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Partenza">
                <input
                  type="date"
                  value={newBooking.checkOut}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, checkOut: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Origine">
                <select
                  value={newBooking.source}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, source: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                >
                  {sourceOptions.map((source) => (
                    <option key={source.value} value={source.value}>
                      {source.label}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField label="Stato">
                <select
                  value={newBooking.status}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, status: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                >
                  {statusOptions
                    .filter((status) => status.value !== "cancelled")
                    .map((status) => (
                      <option key={status.value} value={status.value}>
                        {status.label}
                      </option>
                    ))}
                </select>
              </FormField>

              <FormField label="Prezzo totale">
                <input
                  type="number"
                  step="0.01"
                  value={newBooking.totalPrice}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, totalPrice: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Caparra">
                <input
                  type="number"
                  step="0.01"
                  value={newBooking.depositAmount}
                  onChange={(event) =>
                    setNewBooking({
                      ...newBooking,
                      depositAmount: event.target.value,
                    })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Stato pagamento">
                <select
                  value={newBooking.paymentStatus}
                  onChange={(event) =>
                    setNewBooking({
                      ...newBooking,
                      paymentStatus: event.target.value,
                    })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                >
                  {paymentOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField label="Check-in WelcoMate">
                <select
                  value={newBooking.welcomateStatus}
                  onChange={(event) =>
                    setNewBooking({
                      ...newBooking,
                      welcomateStatus: event.target.value,
                    })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                >
                  {welcomateOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </FormField>

              <label className="md:col-span-2">
                <span className="mb-2 block text-sm font-semibold">Note</span>
                <textarea
                  value={newBooking.notes}
                  onChange={(event) =>
                    setNewBooking({ ...newBooking, notes: event.target.value })
                  }
                  className="min-h-28 w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </label>

              <div className="md:col-span-2">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white"
                >
                  <Plus size={18} />
                  Inserisci prenotazione
                </button>
              </div>
            </form>
          </section>
        )}

        {activeTab === "block" && (
          <section className="mt-8 rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
            <h2 className="font-serif text-3xl">Blocca date</h2>
            <p className="mt-2 text-[#555]">
              Usa questa funzione per manutenzioni, uso personale o periodi non
              vendibili. Il blocco protegge le notti anche sul sito pubblico.
            </p>

            <form onSubmit={createBlock} className="mt-6 grid gap-4 md:grid-cols-2">
              <FormField label="Inizio blocco">
                <input
                  type="date"
                  value={blockForm.checkIn}
                  onChange={(event) =>
                    setBlockForm({ ...blockForm, checkIn: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <FormField label="Fine blocco">
                <input
                  type="date"
                  value={blockForm.checkOut}
                  onChange={(event) =>
                    setBlockForm({ ...blockForm, checkOut: event.target.value })
                  }
                  className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </FormField>

              <label className="md:col-span-2">
                <span className="mb-2 block text-sm font-semibold">Motivo / note</span>
                <textarea
                  value={blockForm.notes}
                  onChange={(event) =>
                    setBlockForm({ ...blockForm, notes: event.target.value })
                  }
                  className="min-h-28 w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                />
              </label>

              <div className="md:col-span-2">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white"
                >
                  <Lock size={18} />
                  Blocca date
                </button>
              </div>
            </form>
          </section>
        )}

        {activeTab === "units" && (
          <section className="mt-8 space-y-6">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                <div>
                  <h2 className="font-serif text-3xl">Unità alloggiative</h2>
                  <p className="mt-2 leading-7 text-[#555]">
                    Base multi-unità: Lunarossa 1 resta funzionante, ma da qui puoi preparare nuove unità con ID, dati, iCal e visibilità separati.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={prepareNewUnit}
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-[#9b6b25] px-6 py-4 font-bold text-white"
                >
                  <Plus size={18} />
                  Prepara nuova unità
                </button>
              </div>

              <div className="mt-6 grid gap-4 lg:grid-cols-3">
                {units.map((unit) => (
                  <button
                    type="button"
                    key={unit.id}
                    onClick={() => setSelectedUnitId(unit.id)}
                    className={`rounded-2xl border p-5 text-left transition ${
                      selectedUnitId === unit.id
                        ? "border-[#0a1d35] bg-[#faf6ee] shadow-sm"
                        : "border-[#e4d8c2] bg-white hover:bg-[#faf6ee]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <Building2 className="text-[#9b6b25]" size={28} />
                      <Pill className={unit.active ? "border-green-200 bg-green-50 text-green-900" : "border-slate-200 bg-slate-100 text-slate-900"}>
                        {unit.active ? "Attiva" : "Bozza"}
                      </Pill>
                    </div>
                    <h3 className="mt-4 font-serif text-2xl">{unit.name}</h3>
                    <p className="mt-1 text-sm text-[#666]">ID: {unit.id}</p>
                    <p className="mt-3 text-sm leading-6 text-[#555]">
                      {unit.maxGuests} ospiti · {unit.bedrooms || 0} camera/e · {unit.bathrooms || 0} bagno/i
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Pill className={unit.publicVisible ? "border-blue-200 bg-blue-50 text-blue-900" : "border-slate-200 bg-slate-100 text-slate-900"}>
                        {unit.publicVisible ? "Pubblica" : "Nascosta"}
                      </Pill>
                      <Pill className={unit.welcomateEnabled ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-slate-100 text-slate-900"}>
                        {unit.welcomateEnabled ? "WelcoMate" : "No WelcoMate"}
                      </Pill>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <h3 className="font-serif text-3xl">Scheda unità </h3>
              <p className="mt-2 leading-7 text-[#555]">
                Per ora il sito pubblico continua a vendere Lunarossa 1. Le nuove unità possono essere preparate qui e attivate nel prossimo step senza mischiare prenotazioni e calendari.
              </p>

              <form onSubmit={saveUnit} className="mt-6 grid gap-4 lg:grid-cols-2">
                <FormField label="ID tecnico unità ">
                  <input
                    value={unitForm.id}
                    onChange={(event) =>
                      setUnitForm({
                        ...unitForm,
                        id: sanitizeUnitId(event.target.value),
                        icalPath: `/api/ical/${sanitizeUnitId(event.target.value)}`,
                      })
                    }
                    placeholder="es. lunarossa2"
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Nome interno">
                  <input
                    value={unitForm.name}
                    onChange={(event) => setUnitForm({ ...unitForm, name: event.target.value })}
                    placeholder="es. Lunarossa 2"
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Nome pubblico">
                  <input
                    value={unitForm.publicName}
                    onChange={(event) => setUnitForm({ ...unitForm, publicName: event.target.value })}
                    placeholder="es. Gelone Lungomare - Lunarossa 2"
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Ordine visualizzazione">
                  <input
                    type="number"
                    min="1"
                    value={unitForm.sortOrder}
                    onChange={(event) => setUnitForm({ ...unitForm, sortOrder: event.target.value })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Ospiti massimi">
                  <input
                    type="number"
                    min="1"
                    value={unitForm.maxGuests}
                    onChange={(event) => setUnitForm({ ...unitForm, maxGuests: event.target.value })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Camere da letto">
                  <input
                    type="number"
                    min="0"
                    value={unitForm.bedrooms}
                    onChange={(event) => setUnitForm({ ...unitForm, bedrooms: event.target.value })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Bagni">
                  <input
                    type="number"
                    min="0"
                    value={unitForm.bathrooms}
                    onChange={(event) => setUnitForm({ ...unitForm, bathrooms: event.target.value })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Cucina presente">
                  <select
                    value={unitForm.hasKitchen ? "yes" : "no"}
                    onChange={(event) => setUnitForm({ ...unitForm, hasKitchen: event.target.value === "yes" })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  >
                    <option value="yes">Sì</option>
                    <option value="no">No</option>
                  </select>
                </FormField>

                <FormField label="CIN">
                  <input
                    value={unitForm.cin}
                    onChange={(event) => setUnitForm({ ...unitForm, cin: event.target.value })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="CIR">
                  <input
                    value={unitForm.cir}
                    onChange={(event) => setUnitForm({ ...unitForm, cir: event.target.value })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Link Booking">
                  <input
                    value={unitForm.bookingUrl}
                    onChange={(event) => setUnitForm({ ...unitForm, bookingUrl: event.target.value })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Link Airbnb">
                  <input
                    value={unitForm.airbnbUrl}
                    onChange={(event) => setUnitForm({ ...unitForm, airbnbUrl: event.target.value })}
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Link iCal esportato dal sito">
                  <div className="flex gap-3">
                    <input
                      value={`https://www.gelone.it${unitForm.icalPath || `/api/ical/${unitForm.id}`}`}
                      readOnly
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          `https://www.gelone.it${unitForm.icalPath || `/api/ical/${unitForm.id}`}`,
                          "Link iCal unità copiato."
                        )
                      }
                      className="rounded-2xl bg-[#0a1d35] px-5 font-bold text-white"
                    >
                      <Copy size={18} />
                    </button>
                  </div>
                </FormField>

                <div className="rounded-2xl border border-[#eadbbf] bg-[#faf6ee] p-5 lg:col-span-2">
                  <div className="grid gap-3 md:grid-cols-3">
                    <label className="flex items-center gap-3 font-semibold">
                      <input
                        type="checkbox"
                        checked={unitForm.active}
                        onChange={(event) => setUnitForm({ ...unitForm, active: event.target.checked })}
                      />
                      Unità attiva
                    </label>
                    <label className="flex items-center gap-3 font-semibold">
                      <input
                        type="checkbox"
                        checked={unitForm.publicVisible}
                        onChange={(event) => setUnitForm({ ...unitForm, publicVisible: event.target.checked })}
                      />
                      Visibile sul sito
                    </label>
                    <label className="flex items-center gap-3 font-semibold">
                      <input
                        type="checkbox"
                        checked={unitForm.welcomateEnabled}
                        onChange={(event) => setUnitForm({ ...unitForm, welcomateEnabled: event.target.checked })}
                      />
                      WelcoMate attivo
                    </label>
                  </div>
                  <p className="mt-3 text-sm leading-6 text-[#666]">
                    Consiglio: lascia le nuove unità in bozza finché non prepariamo foto, tariffe, iCal in ingresso e pagina pubblica multi-alloggio.
                  </p>
                </div>

                <div className="rounded-[2rem] border border-[#eadbbf] bg-[#faf6ee] p-5 lg:col-span-2">
                  <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div>
                      <h4 className="font-serif text-2xl">Foto unità </h4>
                      <p className="mt-1 text-sm leading-6 text-[#666]">
                        Carica foto da computer o telefono con Cloudinary. La foto viene ottimizzata per il sito e collegata alla singola unità: Lunarossa 1 aggiorna la galleria pubblica, Lunarossa 2 resta pronta finché è in bozza.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleCloudinaryPhotoUpload}
                      disabled={photoUploading}
                      className="inline-flex items-center justify-center gap-2 rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white transition hover:bg-[#132f52] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <ImagePlus size={18} />
                      {photoUploading ? "Caricamento..." : "Carica foto con Cloudinary"}
                    </button>
                  </div>

                  {(unitForm.photos || []).length > 0 ? (
                    <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {(unitForm.photos || []).map((photo, index) => (
                        <div key={photo.id || photo.url} className="overflow-hidden rounded-2xl border border-[#e4d8c2] bg-white shadow-sm">
                          <div className="relative h-40 bg-[#eee]">
                            <img src={photo.url} alt={photo.name || `Foto ${index + 1}`} className="h-full w-full object-cover" />
                            {photo.cover && (
                              <span className="absolute left-3 top-3 rounded-full bg-[#0a1d35] px-3 py-1 text-xs font-bold text-white">
                                Copertina
                              </span>
                            )}
                          </div>
                          <div className="space-y-3 p-4">
                            <p className="truncate text-sm font-semibold text-[#0a1d35]">{photo.name || `Foto ${index + 1}`}</p>
                            <div className="grid grid-cols-2 gap-2">
                              <SmallButton
                                onClick={() => setPhotoAsCover(photo)}
                                className="border border-[#d7c49f] bg-white text-[#0a1d35]"
                              >
                                <span className="inline-flex items-center gap-1"><Star size={14} /> Copertina</span>
                              </SmallButton>
                              <SmallButton
                                onClick={() => removeUnitPhoto(photo)}
                                className="border border-red-200 bg-red-50 text-red-800"
                              >
                                <span className="inline-flex items-center gap-1"><Trash2 size={14} /> Elimina</span>
                              </SmallButton>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <SmallButton
                                onClick={() => movePhoto(photo, -1)}
                                disabled={index === 0}
                                className="border border-[#d7c49f] bg-white text-[#0a1d35]"
                              >
                                Prima
                              </SmallButton>
                              <SmallButton
                                onClick={() => movePhoto(photo, 1)}
                                disabled={index === (unitForm.photos || []).length - 1}
                                className="border border-[#d7c49f] bg-white text-[#0a1d35]"
                              >
                                Dopo
                              </SmallButton>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="mt-5 rounded-2xl border border-dashed border-[#d7c49f] bg-white p-5 text-sm leading-6 text-[#666]">
                      Nessuna foto Cloudinary collegata a questa unità. Lunarossa 1 continua a usare le foto attuali del sito finché non carichi nuove foto.
                    </div>
                  )}

                  <p className="mt-4 rounded-2xl bg-white p-4 text-sm font-semibold text-[#0a1d35]">
                    Dopo upload Cloudinary, eliminazione, copertina o ordine foto il sistema salva subito la galleria. Usa <strong>Salva unità </strong> solo se hai modificato anche testi, CIN/CIR o altri dati.
                  </p>
                </div>

                <FormField label="Descrizione interna">
                  <textarea
                    value={unitForm.description}
                    onChange={(event) => setUnitForm({ ...unitForm, description: event.target.value })}
                    className="min-h-28 w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <div className="flex flex-wrap items-end gap-3">
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-2 rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white"
                  >
                    <Save size={18} />
                    Salva unità
                  </button>
                  <button
                    type="button"
                    onClick={() => setUnitForm(createUnitForm(selectedUnit))}
                    className="rounded-full border border-[#0a1d35] px-6 py-4 font-bold"
                  >
                    Annulla modifiche
                  </button>

                  {selectedUnitId !== UNIT_ID && (
                    <button
                      type="button"
                      onClick={deleteSelectedUnit}
                      className="inline-flex items-center justify-center gap-2 rounded-full bg-red-900 px-6 py-4 font-bold text-white"
                    >
                      <Trash2 size={18} />
                      Elimina unità
                    </button>
                  )}
                </div>
              </form>
            </div>
          </section>
        )}

        {activeTab === "settings" && (
          <section className="mt-8 grid gap-6 lg:grid-cols-2">
            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <div className="flex items-center gap-3">
                <Building2 className="text-[#9b6b25]" />
                <h2 className="font-serif text-3xl">Unità abitativa</h2>
              </div>

              <div className="mt-6 grid gap-4">
                <DetailRow label="Unità attuale" value={selectedUnit.name} />
                <DetailRow label="ID tecnico" value={selectedUnit.id} />
                <p className="rounded-2xl bg-[#faf6ee] p-4 text-sm leading-7 text-[#555]">
                  La struttura è già preparata con <strong>unitId</strong>. In
                  futuro potremo aggiungere altre unità senza rifare il PMS da
                  zero.
                </p>
              </div>
            </div>

            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm">
              <div className="flex items-center gap-3">
                <Wifi className="text-[#9b6b25]" />
                <h2 className="font-serif text-3xl">Impostazioni ospiti</h2>
              </div>

              <form onSubmit={(event) => {
                event.preventDefault();
                saveSettings();
              }} className="mt-6 grid gap-4">
                <FormField label="Orario check-in">
                  <input
                    type="time"
                    value={settings.checkInTime}
                    onChange={(event) =>
                      setSettings({ ...settings, checkInTime: event.target.value })
                    }
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Orario check-out">
                  <input
                    type="time"
                    value={settings.checkOutTime}
                    onChange={(event) =>
                      setSettings({ ...settings, checkOutTime: event.target.value })
                    }
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Numero massimo ospiti">
                  <input
                    type="number"
                    min="1"
                    value={settings.maxGuests}
                    onChange={(event) =>
                      setSettings({ ...settings, maxGuests: event.target.value })
                    }
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <div className="rounded-2xl border border-[#eadbbf] bg-[#faf6ee] p-5">
                  <h3 className="font-serif text-2xl text-[#0a1d35]">Tariffe sito diretto</h3>
                  <p className="mt-2 text-sm leading-6 text-[#666]">
                    Queste tariffe compaiono nella home e vengono usate per il totale stimato delle richieste dal sito.
                  </p>
                  <div
                    className={`mt-4 rounded-2xl border p-5 ${
                      settings.directPaymentEnabled
                        ? "border-green-200 bg-green-50"
                        : "border-red-200 bg-red-50"
                    }`}
                  >
                    <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                      <div>
                        <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#9b6b25]">
                          Pagamento diretto dal sito
                        </p>
                        <h3 className="mt-1 font-serif text-2xl text-[#0a1d35]">
                          {settings.directPaymentEnabled ? "Pagamento ON" : "Pagamento OFF"}
                        </h3>
                        <p className="mt-2 text-sm leading-6 text-[#555]">
                          ON mostra all'ospite il pulsante per pagare subito la caparra con Stripe.
                          OFF lascia solo la richiesta senza pagamento.
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            directPaymentEnabled: !Boolean(settings.directPaymentEnabled),
                          })
                        }
                        className={`rounded-full px-6 py-4 font-bold text-white ${
                          settings.directPaymentEnabled ? "bg-green-700" : "bg-red-800"
                        }`}
                      >
                        {settings.directPaymentEnabled ? "Pagamento ON" : "Pagamento OFF"}
                      </button>
                    </div>
                  </div>


                  <div className="mt-4 grid gap-4 md:grid-cols-2">
                    <FormField label="Prezzo diretto per notte (€)">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={settings.nightlyRate}
                        onChange={(event) =>
                          setSettings({ ...settings, nightlyRate: event.target.value })
                        }
                        className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                      />
                    </FormField>

                    <FormField label="Pulizie finali (€)">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={settings.cleaningFee}
                        onChange={(event) =>
                          setSettings({ ...settings, cleaningFee: event.target.value })
                        }
                        className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                      />
                    </FormField>

                    <FormField label="Soggiorno minimo (notti)">
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={settings.minimumNights}
                        onChange={(event) =>
                          setSettings({ ...settings, minimumNights: event.target.value })
                        }
                        className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                      />
                    </FormField>

                    <FormField label="Caparra indicativa (%)">
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="1"
                        value={settings.depositPercent}
                        onChange={(event) =>
                          setSettings({ ...settings, depositPercent: event.target.value })
                        }
                        className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                      />
                    </FormField>
                  </div>

                  <FormField label="Testo tariffa diretto">
                    <input
                      value={settings.directRateText}
                      onChange={(event) =>
                        setSettings({ ...settings, directRateText: event.target.value })
                      }
                      className="w-full rounded-2xl border border-[#d7c49f] bg-white px-4 py-4"
                    />
                  </FormField>
                </div>

                <FormField label="Nome Wi-Fi">
                  <input
                    value={settings.wifiName}
                    onChange={(event) =>
                      setSettings({ ...settings, wifiName: event.target.value })
                    }
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Password Wi-Fi">
                  <input
                    value={settings.wifiPassword}
                    onChange={(event) =>
                      setSettings({ ...settings, wifiPassword: event.target.value })
                    }
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Email notifiche">
                  <input
                    value={settings.notificationEmail}
                    onChange={(event) =>
                      setSettings({
                        ...settings,
                        notificationEmail: event.target.value,
                      })
                    }
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-2 rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white"
                  >
                    <Save size={18} />
                    {settingsSavedAt ? "Impostazioni salvate" : "Salva impostazioni"}
                  </button>

                  {settingsSavedAt && (
                    <div className="rounded-2xl border border-green-200 bg-green-50 px-4 py-3 text-sm font-semibold text-green-900">
                      Salvate alle {settingsSavedAt}. Tariffe, soggiorno minimo e contatti aggiornati.
                    </div>
                  )}
                </div>
              </form>
            </div>

            <div className="rounded-[2rem] border border-[#e4d8c2] bg-white p-6 shadow-sm lg:col-span-2">
              <div className="mb-6 rounded-2xl border border-[#d7c49f] bg-white p-4">
                <h2 className="font-serif text-2xl">Autorizzazioni email</h2>
                <p className="mt-2 text-sm">Valide per tutti gli alloggi. Le modifiche diventano operative solo dopo il salvataggio. Gli invii manuali restano disponibili.</p>
                {[
                  ["staffNewBooking","Avviso nuova prenotazione a te e tuo fratello"],
                  ["guestRequest","Ricezione richiesta dal sito al cliente"],
                  ["guestConfirmation","Conferma al cliente dopo conferma della prenotazione"],
                  ["guestPayment","Notifica pagamento Stripe ricevuto al cliente"],
                  ["staffDailySummary","Promemoria arrivi e partenze allo staff"],
                  ["guestCancellation","Email annullamento al cliente"]
                ].map(([key,label])=><label key={key} className="mt-3 flex items-center gap-3"><input type="checkbox" checked={emailPolicy[key]===true} disabled={!emailPolicyReady||emailPolicySaving} onChange={event=>setEmailPolicy(prev=>({...prev,[key]:event.target.checked}))}/>{label}</label>)}
                <p className="mt-3 text-xs">Istruzioni accesso, WhatsApp e WelcoMate restano manuali.</p>
                <button type="button" disabled={!emailPolicyReady||emailPolicySaving} onClick={saveEmailPolicy} className="mt-4 rounded-full bg-[#0a1d35] px-5 py-3 font-bold text-white disabled:opacity-50">Salva autorizzazioni email</button>
              </div>
              <h2 className="font-serif text-3xl">Sincronizzazione calendari</h2>
              <div className="mt-4 rounded-2xl border border-[#d7c49f] bg-[#faf6ee] p-4">
                <h3 className="font-bold text-lg">Stato di tutti gli alloggi · Booking e Airbnb</h3>
                <p className="mt-1 text-sm">Ultimo tentativo registrato per alloggio e portale. Assenze dal feed non liberano automaticamente le date. Il cron mantiene la frequenza giornaliera.</p>
                <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {units.map(unit => {
                    const log = syncLogs.find(l => l.action === "unit_calendar_sync_result" && l.unitId === unit.id);
                    return <div key={unit.id} className="rounded-xl border bg-white p-3">
                      <p className="font-bold">{unit.name}</p>
                      <p className="text-xs">{log ? formatDateTime(log.createdAt) + " · " + (log.mode === "manual" ? "Manuale" : "Automatica") : "Nessun esito registrato"}</p>
                      {[["booking_ical","Booking"],["airbnb_ical","Airbnb"]].map(([key,label]) => {
                        const result = log?.totals?.sources?.[key];
                        const status = !result ? "Da verificare" : result.state === "not_authorized" ? "Manuale · non autorizzato" : result.state === "manual_only" ? "Autorizzato · solo manuale" : result.state === "not_configured" ? "Link mancante" : result.state === "error" ? "Errore" : result.state === "warning" ? "Da controllare" : result.state === "ok" ? "Letto" : "Da verificare";
                        return <div key={key} className="mt-2 border-t pt-2 text-sm"><strong>{label}: {status}</strong>
                          {result && result.urlPresent && <p>{result.imported || 0} importate/aggiornate · {result.skippedConflict || 0} conflitti · {result.markedForReview || 0} assenze da verificare</p>}
                          {result?.error && <p className="text-red-700">{result.error}</p>}
                          {result?.warning && <p className="text-amber-800">{result.warning}</p>}
                        </div>;
                      })}
                    </div>;
                  })}
                </div>
              </div>
              <p className="mt-2 leading-7 text-[#555]">
                Solo i portali autorizzati per l'alloggio possono leggere o importare il calendario. L'importazione automatica è separata dall'autorizzazione. Le email automatiche seguono le autorizzazioni email salvate; le altre si inviano con i pulsanti dedicati.
              </p>

              <div className="mt-4 rounded-2xl border border-[#d7c49f] bg-white p-4">
                <h3 className="font-bold">Autorizzazioni · {selectedUnit.name}</h3>
                <p className="text-sm mt-1">Gelone/Lunarossa 1 conserva il collegamento Booking preesistente. Gli altri portali e alloggi sono manuali per impostazione iniziale. Salva link per applicare le autorizzazioni.</p>
                {["booking","airbnb"].map(channel => {
                  const allowed = settings[channel+"IcalAuthorized"] ?? (selectedUnitId === UNIT_ID && channel === "booking");
                  const auto = allowed && (settings[channel+"IcalAutomatic"] ?? (selectedUnitId === UNIT_ID && channel === "booking"));
                  return <div key={channel} className="mt-3 border-t pt-3 space-y-2">
                    <label className="flex items-center gap-2"><input type="checkbox" disabled={syncSettingsLoadedUnit !== selectedUnitId} checked={allowed} onChange={event => {
                      const checked=event.target.checked;
                      setSettings(current=>({...current,[channel+"IcalAuthorized"]:checked,...(!checked?{[channel+"IcalAutomatic"]:false}:{})}));
                    }} /> Autorizza collegamento {channel === "booking" ? "Booking" : "Airbnb"}</label>
                    <label className="flex items-center gap-2"><input type="checkbox" disabled={!allowed || syncSettingsLoadedUnit !== selectedUnitId} checked={auto} onChange={event=>setSettings(current=>({...current,[channel+"IcalAutomatic"]:event.target.checked}))} /> Consenti importazione automatica giornaliera</label>
                  </div>;
                })}
                <p className="mt-3 text-xs">Disattivare un feed già collegato a un portale richiede verifica sul portale: le date precedentemente importate potrebbero rimanere memorizzate.</p>
              </div>
              <div className="mt-6 grid gap-4 lg:grid-cols-2">
                <FormField label="iCal Booking">
                  <input
                    value={settings.bookingIcalUrl}
                    onChange={(event) =>
                      setSettings({
                        ...settings,
                        bookingIcalUrl: event.target.value,
                      })
                    }
                    placeholder="https://ical.booking.com/..."
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="iCal Airbnb">
                  <input
                    value={settings.airbnbIcalUrl}
                    onChange={(event) =>
                      setSettings({
                        ...settings,
                        airbnbIcalUrl: event.target.value,
                      })
                    }
                    placeholder="https://www.airbnb.it/calendar/ical/..."
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Link WelcoMate sito diretto">
                  <input
                    value={settings.welcomateUrl}
                    onChange={(event) =>
                      setSettings({
                        ...settings,
                        welcomateUrl: event.target.value,
                      })
                    }
                    className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                  />
                </FormField>

                <FormField label="Calendario iCal del sito Gelone">
                  <div className="flex gap-3">
                    <input
                      readOnly
                      value={`https://www.gelone.it/api/ical/${selectedUnitId}`}
                      className="w-full rounded-2xl border border-[#d7c49f] bg-[#faf6ee] px-4 py-4"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          `https://www.gelone.it/api/ical/${selectedUnitId}`,
                          "Link calendario iCal copiato."
                        )
                      }
                      className="rounded-2xl bg-[#0a1d35] px-5 font-bold text-white"
                    >
                      <Copy size={18} />
                    </button>
                  </div>
                </FormField>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={saveSettings}
                  className="inline-flex items-center gap-2 rounded-full bg-[#0a1d35] px-6 py-4 font-bold text-white"
                >
                  <Save size={18} />
                  Salva link
                </button>

                <button
                  type="button"
                  onClick={syncCalendars}
                  disabled={syncLoading}
                  className="inline-flex items-center gap-2 rounded-full bg-[#9b6b25] px-6 py-4 font-bold text-white disabled:opacity-60"
                >
                  <RefreshCcw size={18} />
                  {syncLoading ? "Sincronizzazione..." : "Sincronizza ora"}
                </button>
              </div>

              <div className="mt-6 grid gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-[#d7c49f] bg-[#faf6ee] p-5">
                  <p className="text-sm uppercase tracking-[0.2em] text-[#9b6b25]">
                    Ultima sincronizzazione automatica
                  </p>

                  {latestAutomaticSyncLog ? (
                    <div className="mt-4 grid gap-3 md:grid-cols-2">
                      <DetailRow
                        label="Quando"
                        value={formatDateTime(latestAutomaticSyncLog.createdAt)}
                      />
                      <DetailRow
                        label="Stato"
                        value={latestAutomaticSyncLog.ok === false ? "Errore" : "Completata"}
                      />
                      <DetailRow
                        label="Importate"
                        value={String(latestAutomaticSyncLog.imported ?? latestAutomaticSyncLog.totals?.imported ?? 0)}
                      />
                      <DetailRow
                        label="Conflitti protetti"
                        value={String(latestAutomaticSyncLog.skippedConflict ?? latestAutomaticSyncLog.totals?.skippedConflict ?? 0)}
                      />
                      <DetailRow
                        label="Ignorate"
                        value={String(latestAutomaticSyncLog.skippedIgnored ?? latestAutomaticSyncLog.totals?.skippedIgnored ?? 0)}
                      />
                      <DetailRow
                        label="Messaggio"
                        value={latestAutomaticSyncLog.message || "Sync automatica completata."}
                      />
                    </div>
                  ) : (
                    <p className="mt-4 rounded-2xl bg-white p-4 text-sm leading-6 text-[#555]">
                      Nessuna sincronizzazione automatica registrata ancora. Verrà compilata dopo il primo passaggio del cron Vercel.
                    </p>
                  )}
                </div>

                <div className="rounded-2xl border border-[#d7c49f] bg-[#faf6ee] p-5">
                  <p className="text-sm uppercase tracking-[0.2em] text-[#9b6b25]">
                    Ultima sincronizzazione manuale
                  </p>

                  {latestManualSyncLog ? (() => {
                    const details = latestManualSyncLog.details || {};

                    return (
                      <div className="mt-4 grid gap-3 md:grid-cols-2">
                        <DetailRow
                          label="Quando"
                          value={formatDateTime(latestManualSyncLog.createdAt)}
                        />
                        <DetailRow
                          label="Admin"
                          value={latestManualSyncLog.adminEmail || "-"}
                        />
                        <DetailRow
                          label="Importate"
                          value={String(details.imported ?? 0)}
                        />
                        <DetailRow
                          label="Conflitti protetti"
                          value={String(details.skippedConflict ?? 0)}
                        />
                      </div>
                    );
                  })() : (
                    <p className="mt-4 rounded-2xl bg-white p-4 text-sm leading-6 text-[#555]">
                      Nessuna sincronizzazione manuale registrata ancora.
                    </p>
                  )}
                </div>
              </div>

                            {syncResult && (() => {
                const totals = syncResult.totals || {};
                const sources = totals.sources || {};
                const bookingSync = sources.booking_ical || {};
                const airbnbSync = sources.airbnb_ical || {};

                return (
                  <div className="mt-6 rounded-2xl border border-[#d7c49f] bg-[#faf6ee] p-5">
                    <p className="text-sm uppercase tracking-[0.2em] text-[#9b6b25]">
                      Riepilogo sincronizzazione
                    </p>

                    <div className="mt-4 grid gap-3 md:grid-cols-2">
                      <DetailRow
                        label="Booking"
                        value={
                          (bookingSync.urlPresent ? "Link presente" : "Link assente") +
                          " · " +
                          (bookingSync.imported || 0) +
                          " importate · " +
                          (bookingSync.skippedConflict || 0) +
                          " conflitti protetti" +
                          " · " +
                          (bookingSync.skippedIgnored || 0) +
                          " ignorate"
                        }
                      />
                      <DetailRow
                        label="Airbnb"
                        value={
                          (airbnbSync.urlPresent ? "Link presente" : "Link assente") +
                          " · " +
                          (airbnbSync.imported || 0) +
                          " importate · " +
                          (airbnbSync.skippedConflict || 0) +
                          " conflitti protetti" +
                          " · " +
                          (airbnbSync.skippedIgnored || 0) +
                          " ignorate"
                        }
                      />
                      <DetailRow
                        label="Eventi assenti da verificare (date mantenute)"
                        value={String(totals.markedForReview ?? 0)}
                      />
                      <DetailRow
                        label="Notti spostate liberate"
                        value={String(totals.movedNightsDeleted ?? 0)}
                      />
                      <DetailRow
                        label="Eventi iCal ignorati manualmente"
                        value={String(totals.skippedIgnored ?? 0)}
                      />
                    </div>

                    <div className={"mt-4 rounded-2xl border p-4 text-sm leading-6 " + (syncResult.ok ? "border-green-200 bg-green-50 text-green-900" : "border-red-200 bg-red-50 text-red-900")}>
                      {syncResult.ok ? "Sincronizzazione conclusa: controlla eventuali conflitti e assenze." : "Sincronizzazione parziale o fallita: controlla i risultati per portale."}
                      Le date già occupate non vengono sovrascritte e le assenze non vengono cancellate automaticamente.
                    </div>
                  </div>
                );
              })()}
            </div>
          </section>
        )}
      </section>
    </main>
  );
}






