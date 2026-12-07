# ADR-0002: Money in integer cents, splits in basis points

- Status: accepted
- Date: 2026-12-07
- Issue: #2

## Context

Troupe splits revenue between creators, refunds sales, and divides shared costs. Floating point
numbers cannot represent most decimal amounts exactly, and naive rounding loses or invents
cents when an amount is divided between several people.

## Decision

- Money is stored and computed as an integer number of cents with a lowercase ISO currency code,
  the same unit Stripe uses. Only two-decimal currencies are supported (`usd`, `cad`, `eur`,
  `gbp`, `aud`); zero-decimal currencies are out of scope for v1.
- Amounts are bounded to ±10 billion units, so `amount × 10,000` stays an exact integer.
- Splits are integer basis points that add up to exactly 10,000.
- All division of money goes through one function, `allocate`, which uses the largest remainder
  method with ties broken by split order. Negative amounts (refunds) are allocated as the mirror
  image of positive ones.

## Consequences

- Allocations always add up to the amount being split, so ledgers balance to the cent.
- A full refund reverses the original allocation exactly.
- Supporting zero-decimal currencies later means adding a minor-unit exponent per currency.
