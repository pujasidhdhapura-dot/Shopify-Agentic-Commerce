/**
 * UCP prices are integers in ISO 4217 minor units ({amount: 262995,
 * currency: "INR"} is ₹2,629.95). These helpers convert using the currency's
 * own number of decimals, so zero-decimal currencies such as JPY work too.
 */
export interface UcpMoney {
  amount: number;
  currency: string;
}

export interface Money {
  /** Major units, e.g. 2629.95 */
  amount: number;
  currency: string;
  /** Display string, e.g. "₹2,629.95" */
  formatted: string;
}

export function currencyDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat("en", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).format(
      amount,
    );
  } catch {
    return `${amount} ${currency}`;
  }
}

export function fromMinorUnits(money: UcpMoney): Money {
  const amount = money.amount / 10 ** currencyDigits(money.currency);
  return {
    amount,
    currency: money.currency,
    formatted: formatMoney(amount, money.currency),
  };
}

export function toMinorUnits(amount: number, currency: string): number {
  return Math.round(amount * 10 ** currencyDigits(currency));
}
