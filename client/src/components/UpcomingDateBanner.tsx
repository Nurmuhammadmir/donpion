"use client";

import { useTranslations } from "next-intl";
import { useCustomerAuth } from "@/components/CustomerAuthProvider";
import { Link } from "@/i18n/Link";

const WINDOW_DAYS = 14;

// How many days until the next occurrence of a recurring "MM-DD" date —
// if it already happened this year, rolls over to next year rather than
// going negative (a birthday on Jan 3 is still "coming up" on Dec 28).
function daysUntilNextOccurrence(mmdd: string): number | null {
  const match = mmdd.match(/^(\d{2})-(\d{2})$/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  let target = new Date(now.getFullYear(), month - 1, day);
  if (target.getTime() < today.getTime()) {
    target = new Date(now.getFullYear() + 1, month - 1, day);
  }
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

// Admin-entered Customer.importantDates (see the Клиенты CRM's "Скоро
// даты" widget) finally pays off on the customer's own side too: a
// logged-in visitor whose birthday/anniversary/etc. is coming up soon
// sees a quiet, personalized nudge instead of the exact same homepage
// everyone else gets. Renders nothing at all for a visitor who isn't
// logged in, or has no dates on file, or none due soon — never a
// generic placeholder in their place.
export default function UpcomingDateBanner() {
  const t = useTranslations("Home");
  const { customer } = useCustomerAuth();

  if (!customer?.importantDates?.length) return null;

  const upcoming = customer.importantDates
    .map((d) => ({ ...d, daysUntil: daysUntilNextOccurrence(d.date) }))
    .filter((d): d is typeof d & { daysUntil: number } => d.daysUntil !== null && d.daysUntil <= WINDOW_DAYS)
    .sort((a, b) => a.daysUntil - b.daysUntil)[0];

  if (!upcoming) return null;

  const timing =
    upcoming.daysUntil === 0 ? t("upcomingToday") : upcoming.daysUntil === 1 ? t("upcomingTomorrow") : t("upcomingInDays", { count: upcoming.daysUntil });

  return (
    <Link
      href="/collection"
      className="block border-b border-hairline bg-hermes-50/40 px-6 py-3 text-center text-sm text-ink transition-colors hover:bg-hermes-50"
    >
      <span className="font-medium">{timing}</span>
      {" — "}
      {upcoming.recipient ? t("upcomingTextFor", { occasion: upcoming.occasion, recipient: upcoming.recipient }) : upcoming.occasion}
      <span className="ml-2 text-hermes-600 underline-offset-4">{t("upcomingCta")}</span>
    </Link>
  );
}
