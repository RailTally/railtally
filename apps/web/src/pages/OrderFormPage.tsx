// New / edit order (roadmap 2.1). Lines are items (picked, or created inline in a short
// pop-up) and parts; shipping, tax, fees and discount are split across them by core. The
// total follows the lines until you type your own (the receipt's number wins). An order in
// another currency asks what it cost you in your own currency (decided 2026-11-25).
// Editing a sale (2.7) changes prices and fees only; its items stay as sold. Expense lines
// (2.8) appear when spend tracking is on in Settings.
//
// A new order can be filled from the shop's invoice PDF (2026-12-05, maintainer request): it's
// read in the browser (lib/pdf-text.ts → core invoice/), lines matching items already entered
// are filled in, the others are listed to add as new items or parts, a preorder deposit bill's
// charge becomes a deposit, and the PDF is attached as the receipt when the order is saved.

import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  Paper,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { expectedOrderTotal } from '@railtally/core/amount';
import { groupTextLines, type InvoiceCredit, type InvoiceLine, parseInvoice } from '@railtally/core/invoice';
import { IconFileInvoice, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { FileButton } from '../components/FileButton.tsx';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from '../components/inputs.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { type QuickItemInitial, QuickItemModal } from '../components/QuickItemModal.tsx';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { useJumpToFirstError, useUnsavedChanges } from '../components/UnsavedChanges.tsx';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';
import { browserDateOrder, todayLocal } from '../lib/dates.ts';
import {
  linesKeptForNewInvoice,
  looksLikeTrack,
  matchItem,
  matchRef,
  matchRetailer,
  matchRoadName,
} from '../lib/invoice-fill.ts';
import { currencyOptions, formatMoney, minorDigits } from '../lib/money.ts';
import { ORDER_STATUS_LABELS, type OrderStatus, type OrderView, useOrder } from '../lib/orders.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { pdfTextItems } from '../lib/pdf-text.ts';
import { useItemSummaries, useReferenceList, useSettings } from '../lib/queries.ts';
import { uuidv7 } from '../lib/uuid.ts';
import { SetForm, type SetInitial } from './NewSetPage.tsx';
import { itemLabel } from './OrderDetailPage.tsx';

export interface LineState {
  /** Stable key for React; also the server id for existing lines. */
  key: string;
  id?: string;
  kind: 'item' | 'parts' | 'expense';
  itemId: string | null;
  expenseCategoryId: string | null;
  description: string;
  quantity: number;
  /** Counted track bought loose (kept as saved; the form doesn't change it): quantity is pieces. */
  arrivesLoose?: boolean;
  /**
   * Ships after the rest of the order, so the order's shipping skips it (§13 2026-12-18). Left
   * unset on a new line until ticked: the box then shows (and saves) the default, on for an item
   * still preordered here.
   */
  shipsLater?: boolean;
  /** Line total (price for the whole line), minor units. */
  totalMinor: number | null;
  /**
   * The price box takes the price of one pack (or piece) instead of the line total: the total
   * is then that times the quantity, worked out again when either changes. Form only, not saved.
   */
  priceEach?: boolean;
  /** The price of one, while priceEach is on. */
  eachMinor?: number | null;
  /**
   * Switched to Each on a total that doesn't split evenly by the quantity: the total and quantity
   * it had then. A new quantity scales that total, so the shown price of one (rounded) is never
   * multiplied back, and going back to the old quantity gives the exact total again (Codex
   * adversarial review of 553906b). Cleared once a price of one is typed.
   */
  eachBasis?: { totalMinor: number; quantity: number } | null;
}

/** The fields above, which only the form uses: left out when telling whether anything changed. */
export function savedLineFields({ priceEach: _p, eachMinor: _e, eachBasis: _b, ...rest }: LineState) {
  return rest;
}

/**
 * minor × times ÷ per, rounded half up, in exact whole numbers: the product can pass what a
 * JavaScript number holds exactly on a big total (Codex review of 909d508).
 */
export function scaleMinor(minor: number, times: number, per: number): number {
  const n = BigInt(minor) * BigInt(times) * 2n + BigInt(per);
  const d = BigInt(per) * 2n;
  // BigInt division cuts toward zero; step down one for a negative remainder to floor it.
  const q = n / d;
  return Number(n % d < 0n ? q - 1n : q);
}

/** A line's quantity changed: a price given for each one carries the total along. */
export function withQuantity(l: LineState, quantity: number): Partial<LineState> {
  if (!l.priceEach) return { quantity };
  if (l.eachBasis) return { quantity, totalMinor: scaleMinor(l.eachBasis.totalMinor, quantity, l.eachBasis.quantity) };
  return l.eachMinor != null ? { quantity, totalMinor: l.eachMinor * quantity } : { quantity };
}

/** Switching the price box between the line total and the price of one. The total stays as it is. */
export function withPriceEach(l: LineState, each: boolean): Partial<LineState> {
  if (!each) return { priceEach: false, eachMinor: null, eachBasis: null };
  const q = Math.max(1, l.quantity);
  if (l.totalMinor == null) return { priceEach: true, eachMinor: null, eachBasis: null };
  const even = l.totalMinor % q === 0;
  return {
    priceEach: true,
    eachMinor: Math.round(l.totalMinor / q),
    eachBasis: even ? null : { totalMinor: l.totalMinor, quantity: q },
  };
}

/** The price box took an amount: a total as it is, or the price of one times the quantity. */
export function withPrice(l: LineState, minor: number | null): Partial<LineState> {
  if (!l.priceEach) return { totalMinor: minor };
  return { eachMinor: minor, eachBasis: null, totalMinor: minor == null ? null : minor * Math.max(1, l.quantity) };
}

/** A quantity box's value: a whole number from 1 up (parts' box once let decimals through). */
export function wholeQuantity(v: number | string): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : 1;
}

/**
 * Loose pieces stay loose when the line's track piece is swapped for another: core treats a new
 * item as a new line, which would otherwise arrive as packs (Codex review of ac40968).
 */
export function trackLineFields(l: Pick<LineState, 'kind' | 'arrivesLoose'>, lot: boolean): { arrivesLoose?: boolean } {
  return l.kind === 'item' && lot && l.arrivesLoose !== undefined ? { arrivesLoose: l.arrivesLoose } : {};
}

/**
 * The lines after an item was made from the order form. A blank item line (the starting one) is
 * filled instead of adding another. Track already on the order comes back as the same shared lot,
 * and an order can't list an item twice (orders.itemOrderTwice): its line gets the extra packs
 * (and price) instead.
 */
export function withMadeItem(
  lines: LineState[],
  made: { key: string; itemId: string; quantity: number; totalMinor: number | null; shipsLater?: boolean },
): LineState[] {
  const kept = lines.filter((l) => !(l.kind === 'item' && !l.itemId && l.totalMinor == null));
  if (kept.some((l) => l.kind === 'item' && l.itemId === made.itemId))
    return kept.map((l) =>
      l.kind === 'item' && l.itemId === made.itemId
        ? {
            ...l,
            quantity: l.quantity + made.quantity,
            totalMinor: made.totalMinor == null ? l.totalMinor : (l.totalMinor ?? 0) + made.totalMinor,
            // The added packs may cost something else: the box goes back to the line total.
            priceEach: false,
            eachMinor: null,
            eachBasis: null,
          }
        : l,
    );
  return [...kept, { ...blank('item'), ...made }];
}

let keySeq = 0;
const newKey = () => `new-${++keySeq}`;

/** An empty line of the given kind. */
const blank = (kind: LineState['kind']): LineState => ({
  key: newKey(),
  kind,
  itemId: null,
  expenseCategoryId: null,
  description: '',
  quantity: 1,
  totalMinor: null,
});

const STATUSES: OrderStatus[] = ['complete', 'open', 'partially_received', 'cancelled'];

export function OrderFormPage() {
  const { collectionId = '', orderId } = useParams();
  const { t } = useTranslation(['orders', 'common']);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const existing = useOrder(collectionId, orderId);
  const items = useItemSummaries(collectionId, { statuses: [] });
  const editing = Boolean(orderId);
  const base = settings.data?.collection.baseCurrency ?? 'USD';

  const [loaded, setLoaded] = useState(false);
  const guard = useInputGuard();
  // The order as the form was filled from it. Saving sends its version, so an edit made
  // elsewhere since (a refetch can update `existing` quietly) is a conflict, not overwritten.
  const [loadedFrom, setLoadedFrom] = useState<OrderView | null>(null);
  // Whether expense lines were left out of the form when it was filled (spend tracking off
  // then). Kept as it was at load, so turning the setting on elsewhere mid-edit can't drop them.
  const [expensesHidden, setExpensesHidden] = useState(false);
  // Items and sets made from this page. They are saved as soon as they're made, so leaving
  // without saving the order asks whether to keep them.
  const [createdHere, setCreatedHere] = useState<string[]>([]);
  /** Items the New item dialog just made: shown on their line before the item list refreshes. */
  const [justMade, setJustMade] = useState<Map<string, { label: string; lot: boolean }>>(new Map());
  const [leaving, setLeaving] = useState(false);
  const [prefilled, setPrefilled] = useState(false);
  const [toTrash, setToTrash] = useState<string[]>([]);
  const [trashing, setTrashing] = useState(false);
  const [retailerId, setRetailerId] = useState<string | null>(null);
  const [orderNumber, setOrderNumber] = useState('');
  const [orderedOn, setOrderedOn] = useState(todayLocal());
  const [status, setStatus] = useState<OrderStatus>('complete');
  const [currency, setCurrency] = useState<string | null>(null);
  // A new order takes the shop's usual currency (Plaza Japan → JPY) until you pick one yourself.
  const [currencyTouched, setCurrencyTouched] = useState(false);
  const retailers = useReferenceList(collectionId, 'retailer', { hidden: true, enabled: !orderId });
  const [lines, setLines] = useState<LineState[]>([]);
  const [shipping, setShipping] = useState<number | null>(null);
  const [tax, setTax] = useState<number | null>(null);
  const [fees, setFees] = useState<number | null>(null);
  const [discount, setDiscount] = useState<number | null>(null);
  const [allocation, setAllocation] = useState<'even' | 'by_price'>('even');
  const [postage, setPostage] = useState<number | null>(null);
  const [netReceived, setNetReceived] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [totalTouched, setTotalTouched] = useState(false);
  const [totalBase, setTotalBase] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [quickAddFor, setQuickAddFor] = useState<string | null>(null);
  // Deposits for preorders added from this form, by item id: recorded once the order is saved.
  const [pendingDeposits, setPendingDeposits] = useState<Record<string, number>>({});
  const [setAddFor, setSetAddFor] = useState<string | null>(null);
  // Invoice autofill: the PDF (attached on save), what reading it found, lines still to add,
  // the deposit charged now on a preorder deposit bill, and a New item started from a line.
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [invoiceNote, setInvoiceNote] = useState<
    | {
        kind: 'filled';
        count: number;
        matched: number;
        warnings: ('linesDontAddUp' | 'noLines')[];
      }
    /** The seller bills in `seller`, amounts kept from the last PDF are in `kept`. */
    | { kind: 'currencyClash'; seller: string; kept: string }
    | { kind: 'noText' | 'failed' }
    | null
  >(null);
  const [invoiceLines, setInvoiceLines] = useState<{ key: string; line: InvoiceLine }[]>([]);
  /**
   * Lines the last invoice added (matched items and "As parts" lines), as it added them: choosing
   * another PDF takes those out again unless you've changed them, so a second invoice replaces
   * the first (Codex review #35). Items made from it ("As new item", sets) stay: they exist now.
   */
  const invoiceAdded = useRef(new Map<string, LineState>());
  // The lines as they are now, read after the PDF is parsed (edits can land while it reads).
  const linesNow = useRef(lines);
  linesNow.current = lines;
  /** The currency of amounts kept when another PDF was chosen (null: none kept). */
  const keptCurrency = useRef<string | null>(null);
  /** One id per new order until it saves: a retry after a lost reply doesn't add it twice (W12). */
  const requestId = useRef(uuidv7());
  /**
   * The form's currency as it is now, for reading a PDF: reading takes a while, the currency can
   * change meanwhile, and undoing the last PDF resets it (Codex review of W8).
   */
  const currencyNow = useRef({ currency, touched: currencyTouched });
  currencyNow.current = { currency, touched: currencyTouched };
  /** What the last invoice put in the order's own fields, to take back out the same way. */
  const invoiceFields = useRef<{
    orderNumber?: string;
    orderedOn?: string;
    status?: OrderStatus;
    retailerId?: string;
    currency?: string;
    total?: number;
    shipping?: number;
    tax?: number;
    fees?: number;
    discount?: number;
  }>({});
  const [orderDeposit, setOrderDeposit] = useState<number | null>(null);
  // Gift cards, store credit and rewards the invoice was paid with: payments, not discounts
  // (Ben, 2026-12-18), recorded when the order is saved unless taken off.
  const [orderCredits, setOrderCredits] = useState<(InvoiceCredit & { key: string })[]>([]);
  const [fromInvoice, setFromInvoice] = useState<{
    key: string;
    priceMinor: number;
    quantity: number;
    preorder: boolean;
    initial: QuickItemInitial;
  } | null>(null);
  const [invoiceSet, setInvoiceSet] = useState<{
    key: string;
    priceMinor: number;
    preorder: boolean;
    initial: SetInitial;
  } | null>(null);
  const makers = useReferenceList(collectionId, 'manufacturer', { enabled: Boolean(invoiceFile) });
  const scales = useReferenceList(collectionId, 'scale', { enabled: Boolean(invoiceFile) });
  const roadNames = useReferenceList(collectionId, 'road_name', { enabled: Boolean(invoiceFile) });

  const cur = currency ?? base;
  const foreign = cur !== base;
  const isSale = existing.data?.direction === 'sale';
  // Editing: no name until the order has loaded, so a sale isn't announced as "Edit order" first.
  usePageTitle(
    editing && existing.isError
      ? t('common:loadFailed.pageTitle')
      : editing && !existing.data
        ? null
        : isSale
          ? t('form.editSale')
          : editing
            ? t('form.editOrder')
            : t('form.newOrder'),
  );
  const spendOn = settings.data?.settings['spend_tracking.enabled'] ?? false;

  // Fill the form once: from the order when editing, or with ?item= when starting from an item.
  useEffect(() => {
    if (loaded || !settings.data) return;
    if (editing) {
      const o = existing.data;
      if (!o) return;
      setLoadedFrom(o);
      setRetailerId(o.retailerId);
      setOrderNumber(o.orderNumber ?? '');
      setOrderedOn(o.orderedOn);
      setStatus(o.status);
      setCurrency(o.currency);
      const spend = settings.data.settings['spend_tracking.enabled'];
      setExpensesHidden(!spend);
      setLines(
        o.lines
          .filter((l) => spend || l.kind !== 'expense')
          .map((l) => ({
            key: l.id,
            id: l.id,
            kind: l.kind,
            itemId: l.itemId,
            expenseCategoryId: l.expenseCategoryId,
            description: l.description ?? '',
            quantity: l.quantity,
            arrivesLoose: l.arrivesLoose,
            shipsLater: l.shipsLater,
            totalMinor: l.lineTotalMinor,
          })),
      );
      setShipping(o.shippingMinor || null);
      setTax(o.taxMinor || null);
      setFees(o.feesMinor || null);
      setDiscount(o.discountMinor || null);
      setPostage(o.shippingCostMinor || null);
      setNetReceived(o.netReceivedMinor);
      setAllocation(o.allocationMethod);
      setTotal(o.totalMinor);
      // Keep following the lines if the saved total already matched them.
      setTotalTouched(o.warnings.some((w) => w.code === 'total_mismatch'));
      setTotalBase(o.currency !== o.baseCurrency ? o.totalBaseMinor : null);
      setNotes(o.notes ?? '');
    } else {
      setCurrency(base);
      // A new order starts with no lines (the + buttons add them), unless it starts from an item.
      const item = params.get('item');
      setLines(item ? [{ ...blank('item'), itemId: item }] : []);
    }
    setLoaded(true);
  }, [loaded, settings.data, editing, existing.data, params, base]);

  // "Put it on an order" from an item: once items load, start from its price and date bought.
  const fromItem = !editing ? params.get('item') : null;
  const fromItemRow = fromItem ? items.data?.find((i) => i.id === fromItem) : undefined;
  // How the form looked once filled in, for the unsaved-changes check below.
  const [opened, setOpened] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once when the item row arrives
  useEffect(() => {
    // Arriving after the form was already shown (it was offline): fill in only if nothing was
    // typed meanwhile, and take the filled-in form as the new starting point (Codex reviews of
    // 269dc10 and e40b172); after edits, leave what's there alone.
    if (!loaded || !fromItemRow) return;
    if (opened !== null && (snapshot !== opened || guard.holdsInvalid())) return;
    if (opened !== null) setOpened(null);
    if (fromItemRow.acquiredOn) setOrderedOn(fromItemRow.acquiredOn);
    const minor =
      fromItemRow.pricePaidMinor != null && fromItemRow.pricePaidCurrency === (currency ?? base)
        ? fromItemRow.pricePaidMinor
        : null;
    if (minor != null)
      setLines((ls) =>
        ls.map((l) => (l.itemId === fromItemRow.id && l.totalMinor == null ? { ...l, totalMinor: minor } : l)),
      );
    setPrefilled(true);
  }, [loaded, fromItemRow?.id]);

  // Unsaved changes (WD-7): everything the form sends, compared with how it looked once filled
  // in (after the order loaded, or after ?item= filled in the item's price and date).
  const snapshot = JSON.stringify([
    retailerId,
    orderNumber,
    orderedOn,
    status,
    currency,
    // Without the Total / Each switch: only the form uses it (Antigravity review of 553906b).
    lines.map(savedLineFields),
    shipping,
    tax,
    fees,
    discount,
    allocation,
    postage,
    netReceived,
    total,
    totalBase,
    notes,
    pendingDeposits,
    orderDeposit,
    orderCredits,
    createdHere,
    totalTouched,
    currencyTouched,
    // A chosen invoice PDF is uploaded on Save, even when it filled in nothing (Codex review of 77392e8).
    invoiceFile ? [invoiceFile.name, invoiceFile.size, invoiceFile.lastModified] : null,
  ]);
  // Offline with the item list never fetched (the query is paused): show the form anyway, so
  // there's still a way back (Codex review of e768bc7). Once shown, it stays shown.
  const filledIn =
    opened !== null ||
    (loaded && (!fromItem || prefilled || (items.isFetched && !fromItemRow) || items.fetchStatus === 'paused'));
  useEffect(() => {
    if (filledIn && opened === null) setOpened(snapshot);
  }, [filledIn, opened, snapshot]);
  const unsaved = useUnsavedChanges(opened !== null && (snapshot !== opened || guard.invalid));
  const firstError = useJumpToFirstError();
  useEffect(() => {
    if (Object.keys(errors).length > 0) firstError.jump();
  }, [errors, firstError.jump]);

  // With spend tracking off, expense lines aren't shown but stay on the order (sent back
  // unchanged on save), so they still count towards the subtotal and total.
  const keptExpenses = (loadedFrom?.lines ?? []).filter((l) => expensesHidden && l.kind === 'expense');
  const linesTotal =
    lines.reduce((a, l) => a + (l.totalMinor ?? 0), 0) + keptExpenses.reduce((a, l) => a + l.lineTotalMinor, 0);
  const calculated = expectedOrderTotal({
    linesTotalMinor: linesTotal,
    shippingMinor: shipping ?? 0,
    taxMinor: tax ?? 0,
    feesMinor: fees ?? 0,
    discountMinor: discount ?? 0,
    direction: isSale ? 'sale' : 'purchase',
  });
  const shownTotal = totalTouched ? total : calculated;

  // An item's own price (typed or imported) starts its line, when the currencies match.
  const priceOf = (itemId: string | null): number | null => {
    const it = items.data?.find((i) => i.id === itemId);
    return it?.pricePaidMinor != null && it.pricePaidCurrency === cur ? it.pricePaidMinor : null;
  };
  // A preorder from another order moves here with its deposit when the order is saved (core
  // orders/service.ts checkLines → billing.ts). Say so under the line.
  const preorderNote = (itemId: string | null): string | undefined => {
    const it = items.data?.find((i) => i.id === itemId);
    const p = it?.purchase;
    if (isSale || it?.status !== 'preordered' || !p || p.orderId === orderId) return undefined;
    const order = [p.retailerName, p.orderNumber && `#${p.orderNumber}`].filter(Boolean).join(' ');
    return order ? t('form.billsPreorder', { order }) : t('form.billsPreorderUnnamed');
  };
  // Ships later: as ticked, or (a new line) on for an item still preordered here, as core sets it
  // when the line is saved without it. A preorder billed from another order ships now.
  const shipsLaterDefault = (itemId: string | null): boolean | undefined => {
    const it = items.data?.find((i) => i.id === itemId);
    return it ? it.status === 'preordered' && preorderNote(itemId) === undefined : undefined;
  };
  const shipsLaterOf = (l: LineState): boolean | undefined => {
    // A preorder billed here from another order ships with this one: core clears it, so the box
    // isn't offered (Codex adversarial review of 10468b1).
    if (isSale || l.kind !== 'item' || preorderNote(l.itemId) !== undefined) return undefined;
    if (l.shipsLater !== undefined || l.id) return l.shipsLater;
    return shipsLaterDefault(l.itemId);
  };
  // Once the list has an item the dialog made, the list is the one to trust: a later refresh
  // that leaves it out (trashed meanwhile) must not bring it back (review of 32a56e1).
  useEffect(() => {
    if (!items.data || justMade.size === 0) return;
    const listed = items.data.filter((i) => justMade.has(i.id));
    if (listed.length === 0) return;
    setJustMade((m) => {
      const next = new Map(m);
      for (const i of listed) next.delete(i.id);
      return next;
    });
  }, [items.data, justMade]);
  const isLot = (itemId: string | null) => {
    const it = items.data?.find((i) => i.id === itemId);
    return it ? it.trackingMode === 'lot' : itemId !== null && justMade.get(itemId)?.lot === true;
  };
  const usedItems = new Set(lines.map((l) => l.itemId).filter(Boolean));
  const itemOptions = useMemo(
    () => [
      ...(items.data ?? [])
        .filter((i) => !i.partOfItemId)
        .map((i) => ({ value: i.id, label: itemLabel(i) }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      // Items in the trash this order still lists: kept on it (the item lists leave them out).
      ...(existing.data?.lines ?? [])
        .filter((l) => l.itemInTrash && l.itemId)
        .map((l) => ({
          value: l.itemId as string,
          label: t('form.itemInTrash', { name: l.itemName ?? t('form.item') }),
        })),
      ...[...justMade]
        .filter(([id]) => !items.data?.some((i) => i.id === id))
        .map(([id, m]) => ({ value: id, label: m.label || t('form.item') })),
    ],
    [items.data, existing.data, justMade, t],
  );

  if (editing && existing.isError) return <LoadError error={existing.error} retry={() => existing.refetch()} />;
  // Until ?item= has filled in its price and date, so nothing typed meanwhile is overwritten or
  // taken as the starting point (Codex review of 77392e8).
  if (!filledIn) return <Loading />;

  const setLine = (key: string, patch: Partial<LineState>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const money = (m: Money | null) => m?.amountMinor ?? null;
  const asMoney = (minor: number | null): Money | null =>
    minor == null ? null : { amountMinor: minor, currency: cur };

  /**
   * Another PDF replaces the last one (Codex review #35 and its review): what the last one filled
   * in and nobody changed since goes, even if the new one can't be read, so an order never mixes
   * two invoices. Runs as the file is picked, against the form as it is then.
   */
  const undoLastInvoice = () => {
    const was = invoiceFields.current;
    if (was.orderNumber !== undefined && orderNumber === was.orderNumber) setOrderNumber('');
    if (was.orderedOn !== undefined && orderedOn === was.orderedOn) setOrderedOn(todayLocal());
    if (was.status !== undefined && status === was.status) setStatus('complete');
    if (was.retailerId !== undefined && retailerId === was.retailerId) setRetailerId(null);
    const same = <V,>(filled: V | undefined, now: V) => filled !== undefined && now === filled;
    const totalGoes = same(was.total, total);
    const shippingGoes = same(was.shipping, shipping);
    const taxGoes = same(was.tax, tax);
    const feesGoes = same(was.fees, fees);
    const discountGoes = same(was.discount, discount);
    if (totalGoes) {
      setTotal(null);
      setTotalTouched(false);
    }
    if (shippingGoes) setShipping(null);
    if (taxGoes) setTax(null);
    if (feesGoes) setFees(null);
    if (discountGoes) setDiscount(null);
    const kept = linesKeptForNewInvoice(lines, invoiceAdded.current);
    // The currency goes back only when no amount is left in it: a kept amount stays in its currency.
    const amountLeft =
      kept.some((l) => l.totalMinor != null) ||
      (!totalGoes && total != null) ||
      (!shippingGoes && shipping != null) ||
      (!taxGoes && tax != null) ||
      (!feesGoes && fees != null) ||
      (!discountGoes && discount != null);
    if (same(was.currency, currency) && !currencyTouched && !amountLeft) {
      setCurrency(null);
      currencyNow.current = { currency: null, touched: false };
    }
    keptCurrency.current = amountLeft ? (currency ?? base) : null;
    invoiceFields.current = {};
    setOrderDeposit(null);
    setOrderCredits([]);
    setLines(kept);
    invoiceAdded.current = new Map();
    setInvoiceLines([]);
  };

  const readInvoice = async (file: File | null) => {
    if (!file) return;
    undoLastInvoice();
    setInvoiceFile(file);
    setReading(true);
    setInvoiceNote(null);
    try {
      const textItems = await pdfTextItems(file);
      if (textItems.length === 0) {
        setInvoiceNote({ kind: 'noText' });
        return;
      }
      const pref = settings.data?.settings['import.date_order'] ?? 'auto';
      const dateOrder = pref === 'auto' ? browserDateOrder() : pref;
      const textLines = groupTextLines(textItems);
      let parsed = parseInvoice(textLines, { dateOrder });
      const shopId = matchRetailer(retailers.data, parsed.text);
      const shop = shopId ? retailers.data?.find((r) => r.id === shopId) : undefined;
      const shopCurrency = typeof shop?.defaultCurrency === 'string' ? shop.defaultCurrency : null;
      // Amounts kept from the last PDF are in one currency and this seller bills in another: an
      // order holds one currency, so this PDF's amounts and lines wait until that's sorted out.
      const now = currencyNow.current;
      // Kept amounts are in the form's currency, which may have changed while the PDF was read
      // (changing it doesn't convert them): they're in the one shown now (Codex review of W8).
      if (keptCurrency.current !== null) keptCurrency.current = now.currency ?? base;
      const clash = keptCurrency.current !== null && shopCurrency !== null && shopCurrency !== keptCurrency.current;
      // The amounts go into the order's currency: one without decimals (JPY) reads the invoice's
      // whole amounts instead (pre-beta review 2026-12-10).
      const amountsIn =
        keptCurrency.current ?? (shopId && !now.touched ? (shopCurrency ?? base) : (now.currency ?? base));
      const decimals = minorDigits(amountsIn);
      if (decimals !== 2) parsed = parseInvoice(textLines, { dateOrder, decimals, currency: amountsIn });
      const filled: typeof invoiceFields.current = {
        orderNumber: parsed.orderNumber || undefined,
        orderedOn: parsed.orderedOn || undefined,
        status: parsed.status || undefined,
        retailerId: shopId || undefined,
        // Amounts kept from before stay in their currency.
        currency: shopId && !now.touched && keptCurrency.current === null ? (shopCurrency ?? base) : undefined,
      };
      if (!clash) {
        filled.total = parsed.totalMinor ?? undefined;
        // Only charges the invoice shows: one you corrected stays when the new one has none.
        filled.shipping = parsed.shippingMinor || undefined;
        filled.tax = parsed.taxMinor || undefined;
        filled.fees = parsed.feesMinor || undefined;
        filled.discount = parsed.discountMinor || undefined;
      }
      if (filled.orderNumber !== undefined) setOrderNumber(filled.orderNumber);
      if (filled.orderedOn !== undefined) setOrderedOn(filled.orderedOn);
      if (filled.status !== undefined) setStatus(filled.status);
      if (filled.retailerId !== undefined) setRetailerId(filled.retailerId);
      if (filled.currency !== undefined) setCurrency(filled.currency);
      if (filled.shipping !== undefined) setShipping(filled.shipping);
      if (filled.tax !== undefined) setTax(filled.tax);
      if (filled.fees !== undefined) setFees(filled.fees);
      if (filled.discount !== undefined) setDiscount(filled.discount);
      if (filled.total !== undefined) {
        setTotal(filled.total);
        setTotalTouched(true);
      }
      invoiceFields.current = filled;
      if (clash && shopCurrency && keptCurrency.current) {
        setInvoiceNote({ kind: 'currencyClash', seller: shopCurrency, kept: keptCurrency.current });
        return;
      }
      setOrderDeposit(parsed.depositMinor);
      setOrderCredits(parsed.credits.map((c) => ({ ...c, key: uuidv7() })));
      // The lines as they are now: the last invoice's are already out, edits made meanwhile are in.
      const taken = new Set(linesNow.current.map((l) => l.itemId).filter((x): x is string => !!x));
      const matched: LineState[] = [];
      const left: { key: string; line: InvoiceLine }[] = [];
      for (const line of parsed.lines) {
        const itemId = matchItem(items.data, line, taken);
        if (itemId) {
          taken.add(itemId);
          // Counted track is bought in packs: the invoice's quantity is how many.
          const quantity = isLot(itemId) ? Math.max(1, line.quantity) : 1;
          // A line the invoice marks as a preorder ships later; the rest ship now (§13 2026-12-18).
          matched.push({
            ...blank('item'),
            itemId,
            quantity,
            totalMinor: line.lineTotalMinor,
            shipsLater: line.preorder,
          });
        } else {
          left.push({ key: newKey(), line });
        }
      }
      setLines((ls) => [...ls, ...matched.filter((m) => !ls.some((l) => l.itemId === m.itemId))]);
      invoiceAdded.current = new Map(matched.map((l) => [l.key, l]));
      setInvoiceLines(left);
      setInvoiceNote({
        kind: 'filled',
        count: parsed.lines.length,
        matched: matched.length,
        warnings: parsed.warnings,
      });
    } catch {
      setInvoiceNote({ kind: 'failed' });
    } finally {
      setReading(false);
    }
  };

  // A line from the invoice becomes a new item (the New item dialog, filled in from it)...
  const newItemFromInvoice = (entry: { key: string; line: InvoiceLine }) => {
    const l = entry.line;
    setFromInvoice({
      key: entry.key,
      priceMinor: l.lineTotalMinor,
      quantity: l.quantity,
      preorder: l.preorder,
      initial: {
        category: l.locomotive ? 'locomotive' : looksLikeTrack(l.text) ? 'track' : 'rolling_stock',
        name: l.name,
        manufacturerId: matchRef(makers.data, l.maker),
        catalogNumber: l.catalogNumber ?? '',
        scaleId: matchRef(scales.data, l.scale),
        roadNameId: matchRoadName(roadNames.data, l.reportingMark),
        roadNumber: l.roadNumber ?? '',
        status: l.preorder || status === 'open' ? 'preordered' : 'owned',
      },
    });
    setQuickAddFor(newKey());
  };
  // ...or a set (the set form, started from it)...
  const setFromInvoiceLine = (entry: { key: string; line: InvoiceLine }) => {
    const l = entry.line;
    setInvoiceSet({
      key: entry.key,
      priceMinor: l.lineTotalMinor,
      preorder: l.preorder,
      initial: {
        manufacturerId: matchRef(makers.data, l.maker),
        catalogNumber: l.catalogNumber ?? '',
        name: l.name,
        scaleId: matchRef(scales.data, l.scale),
        pieces: l.setCount,
        locomotives: l.locomotive && !/\bcars?\b/i.test(l.text),
      },
    });
    setSetAddFor(newKey());
  };
  // ...or a parts line, or is left out.
  const partsFromInvoice = (entry: { key: string; line: InvoiceLine }) => {
    const line: LineState = {
      ...blank('parts'),
      description: entry.line.text.slice(0, 200),
      quantity: entry.line.quantity,
      totalMinor: entry.line.lineTotalMinor,
    };
    invoiceAdded.current.set(line.key, line);
    setLines((ls) => [...ls, line]);
    setInvoiceLines((xs) => xs.filter((x) => x.key !== entry.key));
  };

  /** Cancel: moves the ticked new items (a set with its pieces) to the trash, then leaves. */
  const leaveAndTrash = async () => {
    setTrashing(true);
    let failed = 0;
    for (const id of toTrash) {
      try {
        await api(inCollection(collectionId, `/items/${id}`), { method: 'DELETE' });
      } catch {
        failed++;
      }
    }
    setTrashing(false);
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'item'] });
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
    if (failed) {
      notifications.show({ color: 'red', message: t('form.leave.trashFailed', { count: failed }) });
      return;
    }
    notifications.show({ message: t('form.leave.trashed', { count: toTrash.length }) });
    unsaved.allowLeave();
    navigate('..', { relative: 'path' });
  };

  const save = async () => {
    if (reading) return; // the invoice being read would change the form after saving
    // A box holding a value that isn't valid yet: go to it, as for any other error (P1).
    if (guard.blocked()) {
      firstError.jump();
      return;
    }
    const errs: Record<string, string> = {};
    if (invoiceLines.length > 0) errs.invoiceLines = t('form.invoice.addLinesFirst');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderedOn)) errs.orderedOn = t('form.dateFormat');
    lines.forEach((l) => {
      if (l.kind === 'item' && !l.itemId) errs[`line-${l.key}`] = t('form.pickItem');
      if (l.kind === 'parts' && !l.description.trim()) errs[`line-${l.key}`] = t('form.sayParts');
      if (l.kind === 'expense' && !l.description.trim() && !l.expenseCategoryId)
        errs[`line-${l.key}`] = t('form.pickCategory');
    });
    if (shownTotal == null) errs.total = t('form.needTotal');
    // Hidden expense lines are sent back as they were, in minor units: under a new currency
    // they'd quietly become a different amount (12.34 USD → ¥1,234) that nobody can see.
    if (keptExpenses.length > 0 && loadedFrom && cur !== loadedFrom.currency)
      errs.currency = t('form.currencyHiddenExpenses');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const keptExpenseLines = keptExpenses.map((l) => ({
      id: l.id,
      kind: l.kind,
      expenseCategoryId: l.expenseCategoryId,
      description: l.description,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
      lineTotalMinor: l.lineTotalMinor,
    }));
    const body = {
      retailerId,
      orderNumber: orderNumber.trim() || null,
      orderedOn,
      status,
      currency: cur,
      shippingMinor: shipping ?? 0,
      taxMinor: tax ?? 0,
      feesMinor: fees ?? 0,
      discountMinor: discount ?? 0,
      allocationMethod: allocation,
      subtotalMinor: linesTotal,
      totalMinor: shownTotal ?? 0,
      ...(foreign ? { totalBaseMinor: totalBase } : {}),
      ...(isSale ? { shippingCostMinor: postage ?? 0, netReceivedMinor: netReceived } : {}),
      notes: notes.trim() || null,
      lines: [
        ...lines.map((l) => ({
          ...(l.id ? { id: l.id } : {}),
          kind: l.kind,
          itemId: l.kind === 'item' ? l.itemId : null,
          expenseCategoryId: l.kind === 'expense' ? l.expenseCategoryId : null,
          description: l.kind === 'item' ? null : l.description.trim() || null,
          quantity: l.quantity,
          unitPriceMinor: Math.round((l.totalMinor ?? 0) / Math.max(1, l.quantity)),
          lineTotalMinor: l.totalMinor ?? 0,
          ...trackLineFields(l, isLot(l.itemId)),
          ...(() => {
            const later = shipsLaterOf(l);
            return later === undefined ? {} : { shipsLater: later };
          })(),
        })),
        ...keptExpenseLines,
      ],
    };
    setBusy(true);
    let saved: OrderView;
    try {
      saved = editing
        ? await api<OrderView>(inCollection(collectionId, `/orders/${orderId}`), {
            method: 'PATCH',
            body: { ...body, version: loadedFrom?.version },
          })
        : await api<OrderView>(inCollection(collectionId, '/orders'), {
            method: 'POST',
            body,
            requestId: requestId.current,
          });
    } catch (err) {
      if (err instanceof ApiError) {
        const fieldErrs: Record<string, string> = {};
        for (const [k, v] of Object.entries(err.fields)) {
          const m = /^lines\.(\d+)\./.exec(k);
          const line = m ? lines[Number(m[1])] : undefined;
          fieldErrs[line ? `line-${line.key}` : k] = v[0] ?? 'invalid';
        }
        setErrors(fieldErrs);
        notifications.show({
          color: 'red',
          message: err.code === 'version_conflict' ? t('form.conflict') : err.message,
        });
        // The first Save went through (its reply was lost) and the details changed since: open
        // that order rather than leave a form whose next Save could add another (W12 review).
        const first = err.details.firstId;
        if (!editing && err.details.alreadySaved === true && typeof first === 'string') {
          // The message above says the new details weren't saved; the form's "discard changes?"
          // prompt would only hold the person on a form that can't save (review of 9ad77f0).
          setBusy(false);
          unsaved.allowLeave();
          navigate(`../${first}`, { relative: 'path' });
          return;
        }
      } else {
        notifications.show({ color: 'red', message: t('form.saveFailed') });
      }
      setBusy(false);
      return;
    }
    // The order is saved from here on. Deposits and the invoice PDF are separate requests: if
    // one fails, say so and go to the order anyway, where it can be added. Staying on the form
    // would make Save create a second order, or send an out-of-date version (Codex review W3).
    // Each deposit carries a request id, so one whose reply was lost on the way back is sent
    // once more and the server records it once. If that fails too, the message names each one
    // (what it was for and how much) and says to check the order page before adding it by hand.
    let latest = saved;
    const unconfirmed: string[] = [];
    const deposits: {
      amountMinor: number;
      orderLineId: string | null;
      what: string;
      kind?: string;
      method?: string;
    }[] = [
      ...saved.lines
        .filter((line) => line.itemId && pendingDeposits[line.itemId])
        .map((line) => ({
          amountMinor: pendingDeposits[line.itemId as string] as number,
          orderLineId: line.id as string | null,
          what: line.itemName ?? t('form.item'),
        })),
      // A preorder deposit bill: what was charged now, for the whole order.
      ...(orderDeposit ? [{ amountMinor: orderDeposit, orderLineId: null, what: t('form.wholeOrder') }] : []),
      // A gift card, store credit or rewards the invoice was paid with: a payment for the whole order.
      ...orderCredits.map((c) => ({
        amountMinor: c.amountMinor,
        orderLineId: null,
        kind: 'payment',
        method: t(`form.invoice.credit.${c.kind}`),
        what: t(`form.invoice.credit.${c.kind}`),
      })),
    ];
    for (const { what, ...d } of deposits) {
      // The currency it was typed in, even if the order's changes meanwhile (another tab).
      const body = { kind: 'deposit', paidOn: saved.orderedOn, currency: saved.currency, ...d, requestId: uuidv7() };
      const send = () =>
        api<OrderView>(inCollection(collectionId, `/orders/${saved.id}/payments`), { method: 'POST', body });
      try {
        try {
          latest = await send();
        } catch (err) {
          // No answer (a timeout or a dropped connection): safe to send again with the same id.
          if (err instanceof ApiError && err.status !== 0) throw err;
          latest = await send();
        }
      } catch {
        unconfirmed.push(`${what}: ${formatMoney(d.amountMinor, saved.currency)}`);
      }
    }
    setPendingDeposits({});
    setOrderDeposit(null);
    setOrderCredits([]);
    if (unconfirmed.length) {
      notifications.show({
        color: 'red',
        autoClose: false,
        message: t('form.depositFailed', { count: unconfirmed.length, list: unconfirmed.join('; ') }),
      });
    }
    if (invoiceFile) {
      try {
        const form = new FormData();
        form.set('file', invoiceFile);
        form.set('target', 'order');
        form.set('targetId', saved.id);
        form.set('tag', 'invoice');
        await apiUpload(inCollection(collectionId, '/attachments'), form);
      } catch {
        notifications.show({ color: 'red', message: t('form.invoice.attachFailed') });
      }
    }
    // After a deposit that may not have been recorded, drop the cached copy: the order page then
    // loads fresh (what was really recorded) instead of showing old payments. No waiting here,
    // so a stalled connection can't keep the person on the form of an order that's saved.
    if (unconfirmed.length) queryClient.removeQueries({ queryKey: [collectionId, 'order', saved.id] });
    else queryClient.setQueryData([collectionId, 'order', saved.id], latest);
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'order', saved.id] });
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'orders'] });
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'item'] });
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
    notifications.show({
      message: isSale ? t('form.saleSaved') : editing ? t('form.orderSaved') : t('form.orderAdded'),
    });
    setBusy(false);
    unsaved.allowLeave();
    navigate(editing ? '..' : `../${saved.id}`, { relative: 'path' });
  };

  return (
    <InputGuard value={guard}>
      <Stack maw={900} ref={firstError.ref}>
        {unsaved.prompt}
        <Anchor component={Link} to=".." relative="path" size="sm">
          {isSale ? t('form.backSale') : editing ? t('form.backOrder') : t('form.backOrders')}
        </Anchor>
        <Title order={2}>{isSale ? t('form.editSale') : editing ? t('form.editOrder') : t('form.newOrder')}</Title>

        {!editing && (
          <Paper withBorder p="md" radius="md">
            <Group justify="space-between" wrap="nowrap" align="center">
              <div>
                <Text fw={500} size="sm">
                  {t('form.invoice.title')}
                </Text>
                <Text size="xs" c="dimmed">
                  {t('form.invoice.hint')}
                </Text>
              </div>
              <FileButton onChange={readInvoice} accept="application/pdf">
                {(props) => (
                  <Button
                    variant="light"
                    leftSection={<IconFileInvoice size={16} />}
                    loading={reading}
                    style={{ flexShrink: 0 }}
                    {...props}
                  >
                    {invoiceFile ? t('form.invoice.another') : t('form.invoice.pick')}
                  </Button>
                )}
              </FileButton>
            </Group>
            {/* A currency clash note stays until a PDF is read again: its amounts are still missing. */}
            {invoiceNote && (
              <Alert
                mt="sm"
                variant="light"
                color={invoiceNote.kind === 'filled' && invoiceNote.warnings.length === 0 ? 'rtgreen' : 'orange'}
              >
                {invoiceNote.kind === 'filled' ? (
                  <Stack gap={4}>
                    <Text size="sm">
                      {t('form.invoice.filled', { count: invoiceNote.count, matched: invoiceNote.matched })}
                    </Text>
                    {invoiceNote.warnings.map((w) => (
                      <Text key={w} size="sm">
                        {t(`form.invoice.${w}`)}
                      </Text>
                    ))}
                    <Text size="sm">{t('form.invoice.check')}</Text>
                  </Stack>
                ) : invoiceNote.kind === 'currencyClash' ? (
                  <Text size="sm">
                    {cur === invoiceNote.seller
                      ? t('form.invoice.currencyClashChanged')
                      : t('form.invoice.currencyClash', { seller: invoiceNote.seller, kept: cur })}
                  </Text>
                ) : (
                  <Text size="sm">{t(`form.invoice.${invoiceNote.kind}`)}</Text>
                )}
              </Alert>
            )}
          </Paper>
        )}

        <Paper withBorder p="md" radius="md">
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <ReferenceSelect
              collectionId={collectionId}
              kind="retailer"
              label={isSale ? t('form.soldTo') : t('form.boughtFrom')}
              placeholder={isSale ? t('form.soldToPlaceholder') : t('form.boughtFromPlaceholder')}
              value={retailerId}
              onChange={(id) => {
                setRetailerId(id);
                if (editing || currencyTouched) return;
                const shop = retailers.data?.find((r) => r.id === id);
                const usual = typeof shop?.defaultCurrency === 'string' ? shop.defaultCurrency : null;
                setCurrency(usual ?? base);
              }}
            />
            <TextInput
              label={t('form.orderNumber')}
              value={orderNumber}
              onChange={(e) => setOrderNumber(e.currentTarget.value)}
            />
            <DayInput label={t('form.date')} value={orderedOn} error={errors.orderedOn} onChange={setOrderedOn} />
            {!isSale && (
              <Select
                label={t('form.status')}
                data={(status === 'draft' ? (['draft'] as const) : STATUSES).map((s) => ({
                  value: s,
                  label: ORDER_STATUS_LABELS[s],
                }))}
                // A draft leaves draft only through Approve or Discard (core refuses it here).
                disabled={status === 'draft'}
                description={status === 'draft' ? t('form.statusDraftHint') : undefined}
                value={status}
                allowDeselect={false}
                onChange={(v) => setStatus((v ?? 'complete') as OrderStatus)}
              />
            )}
            <Select
              label={t('form.currency')}
              description={foreign ? t('form.currencyForeign') : t('form.currencyHint')}
              data={currencyOptions(base)}
              value={cur}
              error={errors.currency}
              searchable
              allowDeselect={false}
              onChange={(v) => {
                setCurrency(v ?? base);
                setCurrencyTouched(true);
              }}
            />
          </SimpleGrid>
        </Paper>

        <Paper withBorder p="md" radius="md">
          <Title order={5} mb="sm">
            {isSale ? t('form.whatSold') : t('form.whatBought')}
          </Title>
          <Stack gap="xs">
            {lines.map((l, n) => (
              <Group key={l.key} align="flex-start" wrap="nowrap" gap="xs">
                {l.kind === 'item' && isSale ? (
                  <Text size="sm" style={{ flex: 1 }} pt={6}>
                    {itemOptions.find((o) => o.value === l.itemId)?.label ?? t('form.item')}
                  </Text>
                ) : l.kind === 'expense' ? (
                  <Group gap="xs" style={{ flex: 1 }} wrap="nowrap" align="flex-start">
                    <ReferenceSelect
                      collectionId={collectionId}
                      kind="expense_category"
                      placeholder={t('form.category')}
                      aria-label={t('form.lineCategory', { n: n + 1 })}
                      value={l.expenseCategoryId}
                      onChange={(v) => setLine(l.key, { expenseCategoryId: v })}
                      w={{ base: 120, sm: 180 }}
                    />
                    <TextInput
                      placeholder={t('form.expensePlaceholder')}
                      aria-label={t('form.lineExpense', { n: n + 1 })}
                      value={l.description}
                      onChange={(e) => setLine(l.key, { description: e.currentTarget.value })}
                      error={errors[`line-${l.key}`]}
                      style={{ flex: 1 }}
                    />
                  </Group>
                ) : l.kind === 'item' ? (
                  <Group gap="xs" style={{ flex: 1 }} wrap="nowrap" align="flex-start">
                    <Stack gap={4} style={{ flex: 1 }}>
                      <Select
                        placeholder={t('form.pickItemPlaceholder')}
                        aria-label={t('form.lineItem', { n: n + 1 })}
                        searchable
                        limit={50}
                        nothingFoundMessage={t('form.noSuchItem')}
                        data={itemOptions.filter((o) => o.value === l.itemId || !usedItems.has(o.value))}
                        value={l.itemId}
                        onChange={(v) =>
                          setLine(l.key, {
                            itemId: v,
                            ...(l.totalMinor == null ? { totalMinor: priceOf(v) } : {}),
                            // Another item starts from its own default, not the old item's tick
                            // (Antigravity review of 10468b1).
                            shipsLater: shipsLaterDefault(v),
                            priceEach: false,
                            eachMinor: null,
                            eachBasis: null,
                            // Only counted track has a Packs box: a unit item is always one, or a
                            // hidden old quantity would split its price. (arrivesLoose is only sent
                            // for counted track, so it can stay.)
                            ...(isLot(v) ? {} : { quantity: 1 }),
                          })
                        }
                        error={errors[`line-${l.key}`]}
                        description={preorderNote(l.itemId)}
                        inputWrapperOrder={['input', 'description', 'error']}
                      />
                      {/* A preorder beside in-stock items: the shipping charged now skips it. */}
                      {l.itemId && !isSale && preorderNote(l.itemId) === undefined && (
                        <Checkbox
                          size="xs"
                          label={t('form.shipsLater')}
                          aria-label={t('form.shipsLaterLine', { n: n + 1 })}
                          checked={shipsLaterOf(l) === true}
                          onChange={(e) => setLine(l.key, { shipsLater: e.currentTarget.checked })}
                        />
                      )}
                    </Stack>
                    {/* Counted track is bought in packs: the order brings quantity × pieces per pack. */}
                    {isLot(l.itemId) && (
                      <NumberInput
                        aria-label={l.arrivesLoose ? t('form.loosePieces') : t('form.packs')}
                        description={l.arrivesLoose ? t('form.loosePieces') : t('form.packs')}
                        inputWrapperOrder={['input', 'description', 'error']}
                        min={1}
                        max={100000}
                        allowDecimal={false}
                        w={80}
                        value={l.quantity}
                        onChange={(v) => setLine(l.key, withQuantity(l, wholeQuantity(v)))}
                      />
                    )}
                  </Group>
                ) : (
                  <Group gap="xs" style={{ flex: 1 }} wrap="nowrap" align="flex-start">
                    <TextInput
                      placeholder={t('form.partsPlaceholder')}
                      aria-label={t('form.lineParts', { n: n + 1 })}
                      value={l.description}
                      onChange={(e) => setLine(l.key, { description: e.currentTarget.value })}
                      error={errors[`line-${l.key}`]}
                      style={{ flex: 1 }}
                    />
                    <NumberInput
                      aria-label={t('form.quantity')}
                      allowDecimal={false}
                      min={1}
                      max={100000}
                      w={80}
                      value={l.quantity}
                      onChange={(v) => setLine(l.key, withQuantity(l, wholeQuantity(v)))}
                    />
                  </Group>
                )}
                {(() => {
                  // Lines with a quantity box (counted track, parts) can take the price of one.
                  const counted = (l.kind === 'item' && !isSale && isLot(l.itemId)) || l.kind === 'parts';
                  const each = counted && l.priceEach === true;
                  return (
                    <Stack gap={4} w={{ base: 96, sm: 140 }}>
                      <MoneyInput
                        aria-label={each ? t('form.priceEach') : t('form.price')}
                        placeholder={t('form.price')}
                        currency={cur}
                        value={asMoney(each ? (l.eachMinor ?? null) : l.totalMinor)}
                        onChange={(m) => setLine(l.key, withPrice({ ...l, priceEach: each }, money(m)))}
                        description={
                          each && l.totalMinor != null
                            ? t('form.priceTotalIs', { amount: formatMoney(l.totalMinor, cur) })
                            : undefined
                        }
                        inputWrapperOrder={['input', 'description', 'error']}
                      />
                      {counted && (
                        <SegmentedControl
                          size="xs"
                          aria-label={t('form.priceIs')}
                          value={each ? 'each' : 'total'}
                          data={[
                            { value: 'total', label: t('form.priceModeTotal') },
                            { value: 'each', label: t('form.priceModeEach') },
                          ]}
                          onChange={(v) => setLine(l.key, withPriceEach(l, v === 'each'))}
                        />
                      )}
                    </Stack>
                  );
                })()}
                {!(isSale && l.kind === 'item') && (
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    mt={6}
                    aria-label={t('form.removeLine')}
                    onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                )}
              </Group>
            ))}
            {invoiceLines.length > 0 && (
              <Stack gap={4}>
                <Text size="sm" fw={500}>
                  {t('form.invoice.toAdd')}
                </Text>
                {invoiceLines.map((e) => {
                  // The suggested button comes first. Track comes in packs or variety boxes,
                  // which New item counts ("How it's counted"), so it never suggests As set. A
                  // train or starter set that comes with track is still a set (Antigravity review).
                  const trackPack =
                    looksLikeTrack(e.line.text) &&
                    !e.line.locomotive &&
                    !/\b(starter|train)\s+set\b/i.test(e.line.text);
                  const setFirst = e.line.set && !trackPack;
                  return (
                    <Group key={e.key} wrap="nowrap" gap="xs">
                      <Text size="sm" style={{ flex: 1 }} lineClamp={2}>
                        {e.line.quantity > 1 ? `${t('form.invoice.qty', { count: e.line.quantity })} ` : ''}
                        {e.line.text}
                      </Text>
                      <Text size="sm">{formatMoney(e.line.lineTotalMinor, cur)}</Text>
                      {setFirst && (
                        <Button size="compact-xs" variant="light" onClick={() => setFromInvoiceLine(e)}>
                          {t('form.invoice.asSet')}
                        </Button>
                      )}
                      <Button
                        size="compact-xs"
                        variant={setFirst ? 'subtle' : 'light'}
                        onClick={() => newItemFromInvoice(e)}
                      >
                        {t('form.invoice.asNewItem')}
                      </Button>
                      {!setFirst && (
                        <Button size="compact-xs" variant="subtle" onClick={() => setFromInvoiceLine(e)}>
                          {t('form.invoice.asSet')}
                        </Button>
                      )}
                      <Button size="compact-xs" variant="subtle" onClick={() => partsFromInvoice(e)}>
                        {t('form.invoice.asParts')}
                      </Button>
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        aria-label={t('form.invoice.skip')}
                        onClick={() => setInvoiceLines((xs) => xs.filter((x) => x.key !== e.key))}
                      >
                        <IconTrash size={14} />
                      </ActionIcon>
                    </Group>
                  );
                })}
                {errors.invoiceLines && (
                  <Text c="red" size="xs">
                    {errors.invoiceLines}
                  </Text>
                )}
              </Stack>
            )}
            {orderDeposit != null && orderDeposit > 0 && (
              <Group gap="xs">
                <Text size="sm" c="dimmed">
                  {t('form.invoice.deposit', { amount: formatMoney(orderDeposit, cur) })}
                </Text>
                <Anchor component="button" type="button" size="xs" onClick={() => setOrderDeposit(null)}>
                  {t('form.invoice.noDeposit')}
                </Anchor>
              </Group>
            )}
            {orderCredits.map((c) => (
              <Group gap="xs" key={c.key}>
                <Text size="sm" c="dimmed">
                  {t('form.invoice.paidWith', {
                    what: t(`form.invoice.credit.${c.kind}`),
                    amount: formatMoney(c.amountMinor, cur),
                  })}
                </Text>
                <Anchor
                  component="button"
                  type="button"
                  size="xs"
                  aria-label={t('form.invoice.noCredit', { what: t(`form.invoice.credit.${c.kind}`) })}
                  onClick={() => setOrderCredits((all) => all.filter((o) => o.key !== c.key))}
                >
                  {t('form.invoice.noDeposit')}
                </Anchor>
              </Group>
            ))}
            {isSale && (
              <Text size="xs" c="dimmed">
                {t('form.sellMore')}
              </Text>
            )}
            <Group gap="xs" display={isSale ? 'none' : undefined}>
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => setLines((ls) => [...ls, blank('item')])}
              >
                {t('form.existingItem')}
              </Button>
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => setQuickAddFor(newKey())}
              >
                {t('form.newItem')}
              </Button>
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => setSetAddFor(newKey())}
              >
                {t('form.newSet')}
              </Button>
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => setLines((ls) => [...ls, blank('parts')])}
              >
                {t('form.parts')}
              </Button>
              {spendOn && (
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconPlus size={14} />}
                  onClick={() => setLines((ls) => [...ls, blank('expense')])}
                >
                  {t('form.expense')}
                </Button>
              )}
            </Group>
            {expensesHidden && loadedFrom?.lines.some((l) => l.kind === 'expense') && (
              <Text size="xs" c="dimmed">
                {t('form.expenseKept')}
              </Text>
            )}
          </Stack>
        </Paper>

        <Paper withBorder p="md" radius="md">
          <Title order={5} mb="sm">
            {t('form.extras')}
          </Title>
          <SimpleGrid cols={{ base: 2, sm: 4 }}>
            <MoneyInput
              label={isSale ? t('form.shippingCharged') : t('form.shipping')}
              currency={cur}
              value={asMoney(shipping)}
              onChange={(m) => setShipping(money(m))}
            />
            <MoneyInput
              label={isSale ? t('form.taxCollected') : t('form.tax')}
              currency={cur}
              value={asMoney(tax)}
              onChange={(m) => setTax(money(m))}
            />
            <MoneyInput
              label={t('form.fees')}
              currency={cur}
              value={asMoney(fees)}
              onChange={(m) => setFees(money(m))}
            />
            <MoneyInput
              label={t('form.discount')}
              currency={cur}
              value={asMoney(discount)}
              onChange={(m) => setDiscount(money(m))}
            />
            {isSale && (
              <>
                <MoneyInput
                  label={t('form.postage')}
                  currency={cur}
                  value={asMoney(postage)}
                  onChange={(m) => setPostage(money(m))}
                />
                <MoneyInput
                  label={t('form.received')}
                  description={t('form.ifKnown')}
                  currency={cur}
                  value={asMoney(netReceived)}
                  onChange={(m) => setNetReceived(money(m))}
                />
              </>
            )}
          </SimpleGrid>
          <SimpleGrid cols={{ base: 1, sm: 2 }} mt="sm">
            <Select
              label={t('form.split')}
              description={t('form.splitHint')}
              data={[
                { value: 'even', label: t('form.evenly') },
                { value: 'by_price', label: t('form.byPrice') },
              ]}
              value={allocation}
              allowDeselect={false}
              onChange={(v) => setAllocation((v ?? 'even') as 'even' | 'by_price')}
            />
            <div>
              <MoneyInput
                label={isSale ? t('form.buyerPaid') : t('form.total')}
                description={totalTouched ? t('form.asReceipt') : t('form.followsLines')}
                currency={cur}
                value={asMoney(shownTotal)}
                error={errors.total}
                onChange={(m) => {
                  setTotalTouched(true);
                  setTotal(money(m));
                }}
              />
              {totalTouched && shownTotal !== calculated && (
                <Text size="xs" mt={4}>
                  {t('form.linesComeTo', { amount: formatMoney(calculated, cur) })}{' '}
                  <Anchor component="button" type="button" size="xs" onClick={() => setTotalTouched(false)}>
                    {t('form.useThat')}
                  </Anchor>
                </Text>
              )}
            </div>
          </SimpleGrid>
          {foreign && (
            <Alert color="blue" variant="light" mt="md" title={t('form.costIn', { currency: base })}>
              <Text size="sm" mb="xs">
                {t('form.costInHint')}
              </Text>
              <MoneyInput
                aria-label={t('form.costInLabel', { currency: base })}
                currency={base}
                w={180}
                value={totalBase == null ? null : { amountMinor: totalBase, currency: base }}
                onChange={(m) => setTotalBase(m?.amountMinor ?? null)}
                error={errors.totalBaseMinor}
              />
            </Alert>
          )}
          <Textarea
            label={t('form.notes')}
            mt="md"
            autosize
            minRows={2}
            value={notes}
            onChange={(e) => setNotes(e.currentTarget.value)}
          />
        </Paper>

        <Group justify="flex-end">
          {createdHere.length === 0 ? (
            <Button variant="default" component={Link} to=".." relative="path" onClick={unsaved.allowLeave}>
              {t('form.cancel')}
            </Button>
          ) : (
            <Button
              variant="default"
              onClick={() => {
                setToTrash(createdHere);
                setLeaving(true);
              }}
            >
              {t('form.cancel')}
            </Button>
          )}
          <Button loading={busy} disabled={reading} onClick={save}>
            {isSale ? t('form.saveSale') : editing ? t('form.saveOrder') : t('form.addOrder')}
          </Button>
        </Group>

        <QuickItemModal
          opened={quickAddFor !== null}
          collectionId={collectionId}
          acquiredOn={/^\d{4}-\d{2}-\d{2}$/.test(orderedOn) ? orderedOn : todayLocal()}
          defaultStatus={status === 'open' ? 'preordered' : 'owned'}
          currency={currency ?? settings.data?.collection.baseCurrency ?? 'USD'}
          initial={fromInvoice?.initial ?? null}
          onClose={() => {
            setQuickAddFor(null);
            setFromInvoice(null);
          }}
          onCreated={(itemId, { depositMinor, lot, created, label }) => {
            setJustMade((m) => new Map(m).set(itemId, { label, lot }));
            // A lot that was already there holds track from before: Cancel never offers to trash it.
            if (created) setCreatedHere((ids) => [...ids, itemId]);
            if (depositMinor) setPendingDeposits((d) => ({ ...d, [itemId]: depositMinor }));
            // Counted track: the line counts packs, as many as the invoice line says.
            const quantity = lot && fromInvoice ? fromInvoice.quantity : 1;
            const totalMinor = fromInvoice ? fromInvoice.priceMinor : null;
            const made = { key: quickAddFor ?? newKey(), itemId, quantity, totalMinor };
            setLines((ls) => withMadeItem(ls, fromInvoice ? { ...made, shipsLater: fromInvoice.preorder } : made));
            if (fromInvoice) setInvoiceLines((xs) => xs.filter((x) => x.key !== fromInvoice.key));
            setFromInvoice(null);
            setQuickAddFor(null);
          }}
        />
        <Modal
          opened={setAddFor !== null}
          onClose={() => {
            setSetAddFor(null);
            setInvoiceSet(null);
          }}
          title={t('form.setTitle')}
          size="xl"
        >
          <Text size="sm" c="dimmed" mb="sm">
            {t('form.setHint')}
          </Text>
          {setAddFor !== null && (
            <SetForm
              collectionId={collectionId}
              order={{
                acquiredOn: /^\d{4}-\d{2}-\d{2}$/.test(orderedOn) ? orderedOn : todayLocal(),
                defaultStatus: invoiceSet?.preorder || status === 'open' ? 'preordered' : 'owned',
                currency: currency ?? base,
                ...(invoiceSet ? { initial: invoiceSet.initial } : {}),
              }}
              onCancel={() => {
                setSetAddFor(null);
                setInvoiceSet(null);
              }}
              onSaved={(itemId, { depositMinor }) => {
                setCreatedHere((ids) => [...ids, itemId]);
                if (depositMinor) setPendingDeposits((d) => ({ ...d, [itemId]: depositMinor }));
                setLines((ls) => [
                  ...ls.filter((l) => !(l.kind === 'item' && !l.itemId && l.totalMinor == null)),
                  {
                    ...blank('item'),
                    key: setAddFor ?? newKey(),
                    itemId,
                    // From an invoice line: the set's line takes the invoice's price.
                    totalMinor: invoiceSet ? invoiceSet.priceMinor : null,
                    ...(invoiceSet ? { shipsLater: invoiceSet.preorder } : {}),
                  },
                ]);
                if (invoiceSet) setInvoiceLines((xs) => xs.filter((x) => x.key !== invoiceSet.key));
                setInvoiceSet(null);
                setSetAddFor(null);
              }}
            />
          )}
        </Modal>
        <Modal opened={leaving} onClose={() => setLeaving(false)} title={t('form.leave.title')} size={500}>
          <Text size="sm" mb="sm">
            {t('form.leave.body', { count: createdHere.length })}
          </Text>
          <Stack gap="xs" mb="md">
            {createdHere.map((id) => (
              <Checkbox
                key={id}
                label={(() => {
                  const it = items.data?.find((i) => i.id === id);
                  // Before the list has refreshed, the name the New item dialog gave it.
                  return it ? itemLabel(it) : justMade.get(id)?.label || itemLabel(undefined);
                })()}
                checked={toTrash.includes(id)}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setToTrash((ids) => (on ? [...ids, id] : ids.filter((x) => x !== id)));
                }}
              />
            ))}
          </Stack>
          <Text size="xs" c="dimmed" mb="md">
            {t('form.leave.hint')}
          </Text>
          <Group justify="space-between">
            <Button variant="subtle" onClick={() => setLeaving(false)}>
              {t('form.leave.stay')}
            </Button>
            <Group gap="xs">
              <Button
                variant="default"
                disabled={trashing}
                onClick={() => {
                  unsaved.allowLeave();
                  navigate('..', { relative: 'path' });
                }}
              >
                {t('form.leave.keepAll')}
              </Button>
              <Button color="red" loading={trashing} disabled={toTrash.length === 0} onClick={leaveAndTrash}>
                {t('form.leave.trash', { count: toTrash.length })}
              </Button>
            </Group>
          </Group>
        </Modal>
      </Stack>
    </InputGuard>
  );
}
