---
name: Cashfree BBPS COU — Bill Payments (Bharat Bill Payment System)
description: >
  Use when integrating with Cashfree's BBPS COU (CentralOU) service to fetch and pay bills across
  billers like electricity, water, gas, broadband, insurance, DTH, etc. Triggers: BBPS, bill payment,
  bill fetch, biller, bill-fetch, bill-payment, bbps/cou, BillFetch, BillPayment, ticket raise,
  complaint, agent_id, biller_id, ref_id, bill_fetch_ref_id, transaction_ref_id, ACCEPTED, PROCESSING,
  biller categories, biller info, customer_params, bill_details, biller_response, NBBL, NPCI, COU,
  utility bill, recurring bill, complaint ticket, synchronous response, sync response, data.result,
  HTTP 200 vs 202, biller logo, logo_url, BBPS webhooks, webhook signature, X-Webhook-Signature,
  BILL_PAYMENT_STATUS, BILL_FETCH_STATUS, BILLER_MDM_UPDATED, merchant dashboard webhooks tab.
---

# Cashfree BBPS COU — Bill Payments

> **References available:** This SKILL.md covers the end-to-end bill payment flow and the happy path for all endpoints. For full request/response schemas, field-level constraints, error codes, the complaint/ticket lifecycle, the biller logo API and the full webhook payloads — read `references/REFERENCE.md` in this directory.

---

## 1. Scope & Boundaries

### When to use this skill

- The merchant (acting as an **Agent Institution**) needs to facilitate bill payments on behalf of customers across BBPS-registered billers — electricity boards, gas companies, broadband ISPs, insurance providers, DTH operators, etc.
- The merchant wants to **fetch bills**, **pay bills**, and optionally **raise support tickets** via the Cashfree BBPS COU platform.
- The merchant needs to **look up biller metadata** (categories, biller-specific input params, payment modes, amount limits) or **show biller logos** in its app.
- The merchant wants to **receive BBPS webhooks** (bill fetch, bill validation and bill payment results, biller list updates) and configure them from the **Webhooks** tab of the BBPS COU merchant dashboard.

### When NOT to use this skill

- If the use case is collecting payments *into* the merchant's account (not paying bills on behalf of customers) — use `auto-collect/SKILL.md` or `pg/SKILL.md`.
- If the merchant is paying vendors/beneficiaries — use `payouts/SKILL.md`.

### Mental model

BBPS COU operates as an **async two-phase protocol**:
1. **Initiate** — Submit a request (bill fetch or bill payment). Receive a `ref_id` / `transaction_ref_id` immediately with HTTP 202 and status `ACCEPTED`.
2. **Poll** — Call the corresponding status endpoint with that ID until the status changes from `PROCESSING` to a terminal state (`SUCCESS`, `FAILED`, etc.).

By default this is not a synchronous API: you must poll the status endpoint.

**Synchronous responses (opt-in):** a merchant can ask Cashfree to enable synchronous responses for bill fetch and bill payment. When enabled, the initiate call waits briefly for the final result. If the result is ready in time, the call returns HTTP 200 with the final result in `data.result`, and no polling is needed. Otherwise it returns the usual HTTP 202 and you poll. Always handle both 200 and 202, because a slow biller still returns 202 when the feature is enabled. Set the HTTP client timeout for both initiate calls to at least 30 seconds.

---

## 2. Environments & Auth

| Environment | Base URL |
|---|---|
| Sandbox | `https://sandbox.cashfree.com/bbps/cou` |
| Production | `https://api.cashfree.com/bbps/cou` |

All requests require these headers on every call:

```http
x-client-id: <your-client-id>
x-client-secret: <your-client-secret>
x-api-version: 2025-01-01
```

Credentials are issued per Agent Institution and are available in the [Merchant Dashboard](https://merchant.cashfree.com/verificationsuite/developers/api-keys) for both sandbox and production environments.

### Sandbox agent IDs and device block values

Use these pre-configured agent IDs and device block values when testing in the sandbox environment. Only three initiating channels are supported.

| Initiating channel | Channel code | Sandbox agent ID |
|---|---|---|
| Internet Banking (Post-login) | `INTB` | `CH01CH02INB516193127` |
| Mobile Banking (Post-login) | `MOBB` | `CH01CH02MBBPAL001085` |

**INTB device block (bill fetch `agent_device_info` / bill payment `agent.device.tag`):**
```
init_channel / INITIATING_CHANNEL: INTB
ip / IP:  124.170.23.24
mac / MAC: 01-23-45-67-89-ab
```

**MOBB device block:**
```
init_channel / INITIATING_CHANNEL: MOBB
ip / IP:   124.170.23.24
imei / IMEI: 123456789012345
os / OS:   IOS
app / APP:  AGENTAPP
```

> Note: for bill fetch, pass these as named fields under `agent_device_info`. For bill payment, pass them as name-value pairs in the `agent.device.tag` array.

### Sandbox auto bill simulator (Loan Repayment)

Use biller `SWAR00027NAT2J` (category: Loan Repayment) to test without real customer data. Pass `CF_AUTO_GENERATE` as the value for any `input_params` entry — the system auto-generates a bill and returns a `ref_id` you can poll immediately.

---

## 3. Endpoint Overview

| Purpose | Method | Path |
|---|---|---|
| Get biller categories | GET | `/v1/billers/categories` |
| Get biller info | POST | `/v1/billers/info` |
| Get biller logo | GET | `/v1/billers/{biller_id}/logo` |
| Initiate bill fetch | POST | `/v1/billers/request/bill-fetch` |
| Get bill fetch status | POST | `/v1/billers/response/bill-fetch` |
| Initiate bill payment | POST | `/v1/billers/request/bill-payment` |
| Get bill payment status | POST | `/v1/billers/response/bill-payment` |
| Raise support ticket | POST | `/v1/billers/request/ticket` |
| Get ticket status | POST | `/v1/billers/response/ticket-status` |
| Get agent institution wallet balance | GET | `/agent/{agentId}/wallet/balance` |
| Get agent institution wallet ledger | POST | `/agent/{agentId}/wallet/ledger` |

---

## 4. End-to-End Flow

```
1. GET  /v1/billers/categories              → list of category labels (optional discovery)
2. POST /v1/billers/info                    → biller details, input params, payment modes, flow config
3. POST /v1/billers/request/bill-fetch      → 202 ACCEPTED, ref_id + flow returned
                                               (or 200 OK with data.result if synchronous responses are enabled)
                                               (skip for DIRECT_PAY billers — go straight to step 5a)
4. POST /v1/billers/response/bill-fetch     → poll with ref_id until terminal message (skip if step 3 returned 200)

[PG payment layer — happens before bill payment]
5a. POST /pg/orders (Cashfree PG)           → create order with bbps block (bill_fetch_ref_id, biller_id, agent_id)
5b. Customer completes payment via Cashfree PG (Checkout / SDK)

6. POST /v1/billers/request/bill-payment    → 202 ACCEPTED, transaction_ref_id returned
                                               (or 200 OK with data.result if synchronous responses are enabled)
7. POST /v1/billers/response/bill-payment   → poll with bill_fetch_ref_id + transaction_ref_id (skip if step 6 returned 200)

[Optional — for disputes]
8. POST /v1/billers/request/ticket          → 202 ACCEPTED, ref_id returned
9. POST /v1/billers/response/ticket-status  → poll with ref_id until resolved
```

**Flow is determined by biller config (priority order):**

| Priority | `fetch_requirement` | `support_bill_validation` | Flow |
|---|---|---|---|
| 1 | `MANDATORY` | Any | `FETCH_AND_PAY` |
| 2 | `NOT_SUPPORTED` | `MANDATORY` or `OPTIONAL` | `VALIDATE_AND_PAY` |
| 3 | `NOT_SUPPORTED` | `NOT_SUPPORTED` | `DIRECT_PAY` |
| 4 | `OPTIONAL` | `MANDATORY` | `VALIDATE_AND_PAY` |
| 5 | `OPTIONAL` | Any other | `FETCH_AND_PAY` |

For `DIRECT_PAY` billers (e.g. donation billers), skip bill fetch entirely and go directly to bill payment.

**How `VALIDATE_AND_PAY` differs from `FETCH_AND_PAY`:**

`VALIDATE_AND_PAY` billers require identity validation before payment but do not return bill details. The flow still calls the bill fetch and poll endpoints, but the response is different:

| | `FETCH_AND_PAY` | `VALIDATE_AND_PAY` |
|---|---|---|
| Call bill fetch? | Yes | Yes |
| Poll response includes `bill_details` | Yes | No |
| Poll response includes `biller_response` | Yes | No |
| Poll response includes `additional_info` | Yes | Yes |
| What to echo in payment `bill_details`? | Echo `customer_params` from fetch response | Use the original `input_params` from your fetch request |
| What to echo in payment `biller_response`? | Echo full `biller_response` from fetch | Omit or send empty — no bill data returned |

For `VALIDATE_AND_PAY`, the bill fetch poll response (`message` = `"Bill details fetched successfully"`) only contains:
```json
{
  "bill_fetch_response": { "ref_id": "...", "approval_ref_num": "...", "response_code": "000" },
  "additional_info": { "tag": [...] }
}
```
No `bill_details` or `biller_response` will be present. Proceed to bill payment using the customer's original input params and omit `biller_response` from the payment request.

---

## 5. Step-by-Step: Happy Path

### Step 1 — Get Biller Categories (optional discovery)

```http
GET /v1/billers/categories
```

Response:
```json
{
  "status": "OK",
  "message": "Biller categories fetched successfully",
  "data": [
    "Broadband Postpaid", "Cable TV", "Clubs and Associations", "Credit Card",
    "DTH", "Donation", "Education", "Electricity", "Fastag", "Gas",
    "Hospital", "Hospital and Pathology", "Insurance", "LPG Gas",
    "Landline Postpaid", "Loan Repayment", "Mobile Postpaid",
    "Municipal Services", "Municipal Taxes", "Recurring Deposit",
    "Rental", "Subscription", "Water"
  ]
}
```

---

### Step 2 — Get Biller Info

Use this to discover the `biller_id`, the customer input fields required (e.g. account number, consumer number), supported payment modes, and whether bill fetch is mandatory before payment (`fetch_requirement`).

```http
POST /v1/billers/info
Content-Type: application/json

{
  "biller_fetch_request": {
    "biller_id": ["UPCL123"],
    "biller_category_name": ["Electricity"]
  }
}
```

Response includes `biller_customer_params`, `biller_payment_modes`, `fetch_requirement`, and `payment_amount_exactness`.

> **Tip:** Cache the biller categories and biller info responses — this data changes infrequently. Avoid calling these on every user request.

#### Biller logo (optional)

To show a biller's logo in your app, call the logo API with the `biller_id` from biller info. It returns a URL to the logo image; it does not return the image itself.

```http
GET /v1/billers/{biller_id}/logo
```

Response (HTTP 200):
```json
{
  "status": "OK",
  "message": "Biller logo fetched successfully",
  "data": {
    "biller_id": "UPCL123",
    "logo_url": "https://<cdn-host>/billers/UPCL123.png"
  }
}
```

- `biller_id` must be letters and digits only. Any other value returns HTTP 400.
- A biller with no logo uploaded, or an unknown `biller_id`, returns HTTP 404 (`code` = `not_found`). Show a placeholder (for example the biller's initials or a category icon) instead of failing the screen.
- This API has a lower rate limit than the others (20 requests per 60 seconds). Cache `logo_url` per `biller_id` and load the image from the URL. Do not call the API every time you render a biller list.

---

### Step 3 — Initiate Bill Fetch

> **Note:** Skip this step for `DIRECT_PAY` billers (where both `fetch_requirement` and `support_bill_validation` are `NOT_SUPPORTED`). Calling this API for a DIRECT_PAY biller will return a validation error. Go directly to Step 5.

```http
POST /v1/billers/request/bill-fetch
Content-Type: application/json

{
  "bill_fetch_request": {
    "agent_id": "AGENT001",
    "biller_id": "UPCL123",
    "customer_info": {
      "customer_mobile": "9999999999",
      "customer_email": "customer@example.com"
    },
    "input_params": {
      "input": [
        { "param_name": "Consumer Number", "param_value": "12345678" }
      ]
    },
    "agent_device_info": {
      "init_channel": "INTB",  // Supported: MOBB | INTB | AGT
      "ip": "192.168.1.1",
      "mac": "01:23:45:67:89:AB"
      // Required fields by init_channel:
      // INTB → ip, mac
      // MOBB → ip, imei, os, app
      // AGT  → terminal_id, mobile, geo_code, postal_code
    }
  }
}
```

Response (HTTP 202):
```json
{
  "status": "ACCEPTED",
  "message": "Bill fetch request accepted for processing",
  "data": {
    "ref_id": "REF20241201001",
    "status": "PROCESSING",
    "flow": "FETCH_AND_PAY"
  }
}
```

Store `ref_id` — needed for status polling and as `bill_fetch_ref_id` in payment. Store `flow` — it determines which fields to expect in the poll response (`FETCH_AND_PAY` | `VALIDATE_AND_PAY` | `DIRECT_PAY`).

**Synchronous response (HTTP 200, only if enabled for the merchant):** if the final result is ready in time, the same call returns HTTP 200 instead of 202. `data.status` is `SUCCESS` or `FAILED`, and `data.result` is identical to the `data` object returned by the bill fetch status API in Step 4. Skip Step 4 and use `data.result` directly.

```json
{
  "status": "OK",
  "message": "Bill details fetched successfully",
  "data": {
    "ref_id": "REF20241201001",
    "status": "SUCCESS",
    "flow": "FETCH_AND_PAY",
    "result": {
      "bill_fetch_response": {
        "ref_id": "REF20241201001",
        "approval_ref_num": "NBBL_APPR_001",
        "response_code": "000",
        "response_reason": "Success"
      },
      "bill_details": {
        "customer_params": {
          "tag": [{ "name": "Consumer Number", "value": "12345678" }]
        }
      },
      "biller_response": {
        "customer_name": "John Doe",
        "amount": "1200.00",
        "due_date": "2024-12-31",
        "bill_number": "BILL2024001",
        "bill_period": "NOV-2024"
      }
    }
  }
}
```

On failure the response is still HTTP 200, with `message` = `"Bill request failed"`, `data.status` = `"FAILED"`, and the failure details in `data.result.bill_fetch_response`.

---

### Step 4 — Poll Bill Fetch Status

Skip this step if Step 3 returned HTTP 200.

Poll at increasing intervals: 5s → 15s → 30s → 1 min → 3 min. Stop when `message` is `"Bill details fetched successfully"` or `"Bill request failed"`. If still processing after your retry limit, treat as timeout and raise a support ticket.

```http
POST /v1/billers/response/bill-fetch
Content-Type: application/json

{ "ref_id": "REF20241201001" }
```

Success response (HTTP 200):
```json
{
  "status": "OK",
  "message": "Bill details fetched successfully",
  "data": {
    "bill_fetch_response": {
      "ref_id": "REF20241201001",
      "approval_ref_num": "NBBL_APPR_001",
      "response_code": "000",
      "response_reason": "Success"
    },
    "bill_details": {
      "customer_params": {
        "tag": [{ "name": "Consumer Number", "value": "12345678" }]
      }
    },
    "biller_response": {
      "customer_name": "John Doe",
      "amount": "1200.00",
      "due_date": "2024-12-31",
      "bill_number": "BILL2024001",
      "bill_period": "NOV-2024"
    }
  }
}
```

> Amount is in **rupees** — `"1200.00"` = ₹1200.00.

---

### Step 5a — Create Cashfree PG Order

Before initiating the BBPS bill payment, create a Cashfree PG order with a `bbps` block. The `bbps` block links the PG order to the bill fetch and is required for BBPS payments.

```http
POST /pg/orders
x-client-id: <your-client-id>
x-client-secret: <your-client-secret>
x-api-version: 2025-01-01
Content-Type: application/json

{
  "order_amount": 1200.00,             // bill amount in INR (use biller_response.amount directly)
  "order_currency": "INR",
  "customer_details": {
    "customer_id": "CUST001",
    "customer_phone": "9999999999"
  },
  "bbps": {
    "bill_fetch_ref_id": "REF20241201001",   // ref_id from bill fetch
    "biller_id": "UPCL123",
    "agent_id": "AGENT001"
  }
}
```

> All three fields in the `bbps` block — `bill_fetch_ref_id`, `biller_id`, and `agent_id` — are required.

---

### Step 5b — Customer Completes Payment via Cashfree PG

Use the PG order response (payment session) to render the Cashfree Checkout or invoke the SDK so the customer can complete the payment. Once the customer pays successfully through PG, proceed to Step 6.

---

### Step 6 — Initiate Bill Payment

Use `ref_id` from Step 3 as `bill_fetch_ref_id`. Echo back `biller_response` and `bill_details` exactly as received from Step 4.

```http
POST /v1/billers/request/bill-payment
Content-Type: application/json

{
  "bill_payment_request": {
    "head": {
      "bill_fetch_ref_id": "REF20241201001",   // required — ref_id from bill fetch
      "pg_reference_id": "PG_ORDER_001"         // required — your internal order ID
    },
    "customer": {
      "mobile": "9999999999",
      "tag": [{ "name": "EMAIL", "value": "customer@example.com" }]  // optional — EMAIL | AADHAAR | PAN
    },
    "agent": {
      "id": "AGENT001",
      "device": {
        "tag": [
          { "name": "INITIATING_CHANNEL", "value": "INTB" },  // Supported: MOBB | INTB | AGT
          { "name": "IP", "value": "192.168.1.1" }
        ]
      }
    },
    "bill_details": {
      "biller": { "id": "UPCL123" },           // required — biller ID
      "customer_params": {
        "tag": [{ "name": "Consumer Number", "value": "12345678" }]
      }
    },
    "biller_response": { ... },                 // echo back from bill fetch status
    "additional_info": { "tag": [] },           // echo back from bill fetch status
    "payment_method": {
      "quick_pay": "No",                        // required — "Yes" if paying without prior fetch
      "split_pay": "No",                        // required
      "off_us_pay": "No",                       // required
      "payment_mode": "UPI"                     // must match biller_payment_modes
    },
    "amount": {
      "amt": {
        "amount": "1200.00",                    // rupees — must match bill amount for Exact billers
        "cust_conv_fee": "10.00",               // customer convenience fee (CCF1) in rupees
        "cou_cust_conv_fee": "15.00",           // COU convenience fee (CCF2) in rupees
        "currency": "356"                       // numeric INR code
      }
    },
    "payment_information": {
      "tag": [{ "name": "VPA", "value": "customer@upi" }]  // required — instrument details by payment mode
    }
  }
}
```

Response (HTTP 202):
```json
{
  "status": "ACCEPTED",
  "message": "Bill payment request accepted for processing",
  "data": {
    "bill_fetch_ref_id": "REF20241201001",
    "transaction_ref_id": "TXN20241201001",
    "status": "PROCESSING"
  }
}
```

**Synchronous response (HTTP 200, only if enabled for the merchant):** if the final status is ready in time, the same call returns HTTP 200 instead of 202. `data.status` is `SUCCESS` or `FAILED`, and `data.result` is identical to the `data` object returned by the bill payment status API. Skip the polling step and use `data.result` directly.

```json
{
  "status": "OK",
  "message": "Payment successful",
  "data": {
    "bill_fetch_ref_id": "REF20241201001",
    "transaction_ref_id": "TXN20241201001",
    "status": "SUCCESS",
    "result": {
      "bill_payment_response": {
        "head": { "bill_fetch_ref_id": "REF20241201001" },
        "reason": {
          "approval_ref_num": "APPR123456",
          "response_code": "000",
          "response_reason": "Successful"
        },
        "txn": { "transaction_ref_id": "TXN20241201001" },
        "bill_details": { "customer_params": { "tag": [{ "name": "Consumer Number", "value": "12345678" }] } },
        "biller_response": { "customer_name": "John Doe", "amount": "1200.00", "cust_conv_fee": "0.00" }
      }
    }
  }
}
```

On failure the response is still HTTP 200, with `message` = `"Payment failed"`, `data.status` = `"FAILED"`, and the failure reason in `data.result.bill_payment_response.reason`.

> Do not resend a bill payment request after a client timeout or an HTTP 202. Resending can create a duplicate payment. Poll the bill payment status API instead.

---

### Step 6 — Poll Bill Payment Status

Skip this step if the bill payment request returned HTTP 200.

Poll at increasing intervals: 5s → 15s → 30s → 1 min → 3 min. Stop when `message` is `"Payment successful"` or `"Payment failed"`. Continue polling while `message` is `"Payment is still being processed"`. If still processing after your retry limit, treat as timeout and raise a support ticket.

```http
POST /v1/billers/response/bill-payment
Content-Type: application/json

{
  "bill_fetch_ref_id": "REF20241201001",
  "transaction_ref_id": "TXN20241201001"
}
```

Success response (HTTP 200):
```json
{
  "status": "OK",
  "message": "Payment successful",
  "data": {
    "bill_payment_response": {
      "head": { "bill_fetch_ref_id": "REF20241201001" },
      "reason": {
        "approval_ref_num": "APPR123456",
        "response_code": "000",
        "response_reason": "Successful"
      },
      "txn": { "transaction_ref_id": "TXN20241201001" },
      "bill_details": { "customer_params": { "tag": [{ "name": "Consumer Number", "value": "12345678" }] } },
      "biller_response": { "customer_name": "John Doe", "amount": "1200.00", "cust_conv_fee": "0.00" }
    }
  }
}
```

---

### Step 7 (Optional) — Raise Support Ticket

Use when a transaction needs follow-up or the customer disputes a completed payment. The `disposition` field must use a predefined code (D11–D32) — see `references/REFERENCE.md` for the full disposition code table.

```http
POST /v1/billers/request/ticket
Content-Type: application/json

{
  "ticket_raise_request": {
    "agent_id": "AGENT001",
    "txn_reference_id": "TXN20241201001",
    "disposition": "D11",
    "description": "Payment deducted but biller not updated",
    "customer_mobile": "9999999999",
    "customer_email_id": "customer@example.com",
    "customer_name": "John Doe"
  }
}
```

Response (HTTP 202):
```json
{
  "status": "ACCEPTED",
  "message": "Ticket raise request accepted",
  "data": {
    "ref_id": "TKT_REF_001",
    "status": "PROCESSING"
  }
}
```

---

### Step 8 (Optional) — Get Ticket Status

Poll at increasing intervals: 5s → 15s → 30s → 1 min → 3 min. Stop when `message` is `"Ticket details fetched successfully"` or `"Ticket request failed"`. If still processing after your retry limit, contact Cashfree support with the `ref_id`.

```http
POST /v1/billers/response/ticket-status
Content-Type: application/json

{ "ref_id": "TKT_REF_001" }
```

Response (HTTP 200):
```json
{
  "status": "OK",
  "message": "Ticket details fetched successfully",
  "data": {
    "ref_id": "TKT_REF_001",
    "ticket_id": "TKT001",
    "ticket_status": "ASSIGNED",
    "ticket_type": "DISPUTE",
    "assigned": "BILLER",
    "response_code": "000",
    "response_reason": "SUCCESS",
    "description": "Payment deducted but biller not updated"
  }
}
```

---

### Webhooks (optional) — configure from the merchant dashboard

Instead of relying only on polling, you can receive the final results as webhooks. BBPS webhooks are configured in the BBPS COU merchant dashboard, not through an API.

**Set up (BBPS COU dashboard → Webhooks → Configuration):**
1. Click **Add webhook** and enter your HTTPS endpoint URL.
2. **Test** the endpoint. Cashfree sends a sample payload, and you can continue only when your endpoint answers with HTTP 2xx.
3. Pick the version (`2026-01-01`) and the events to receive.
4. Optionally set a retry policy for failed deliveries, then save.

You can edit, deactivate or delete an endpoint from the same table. Webhooks run on your Payment Gateway account: if Payment Gateway is not activated for the account, the tab shows an error. In that case, contact Cashfree support.

**Delivery history (Webhooks → Logs):** lists each delivery with its status. You can filter by status and webhook type, and search by entity ID (the `bill_fetch_ref_id`, `ref_id` or `transaction_ref_id`).

**Events:**

| Dashboard event | `event` in payload | Sent when | Reference ID in payload |
|---|---|---|---|
| Bill payment status | `BILL_PAYMENT_STATUS` | a bill payment gets a result | `transaction_ref_id` (+ `bill_fetch_ref_id`) |
| Bill fetch status | `BILL_FETCH_STATUS` | a bill fetch gets a result | `bill_fetch_ref_id` |
| Bill validation status | `BILL_VALIDATION_STATUS` | a bill validation (`VALIDATE_AND_PAY`) gets a result | `ref_id` |
| Biller MDM updated | `BILLER_MDM_UPDATED` | a periodic run finds billers updated in the last 24 hours (up to 50 billers per webhook) | `billers[]` (same shape as biller info) |

The dashboard lists events with a `BBPS_` prefix (for example `BBPS_BILL_PAYMENT_STATUS`). The `event` field in the payload uses the plain name.

Example payload (`BILL_PAYMENT_STATUS`; fields with no value are left out):
```json
{
  "webhook_id": "BILL_PAYMENT_1234",
  "version": "1.0",
  "event": "BILL_PAYMENT_STATUS",
  "status": "SUCCESS",
  "agent_id": "AGENT001",
  "bill_fetch_ref_id": "REF20241201001",
  "transaction_ref_id": "TXN20241201001",
  "approval_ref_num": "APPR123456",
  "response_code": "000",
  "response_reason": "Successful",
  "bill_details": { "customer_params": { "tag": [{ "name": "Consumer Number", "value": "12345678" }] } },
  "biller_response": { "customer_name": "John Doe", "amount": "1200.00", "cust_conv_fee": "0.00" }
}
```

**Verify every webhook before trusting it.** Each request carries:

| Header | Value |
|---|---|
| `X-Webhook-Timestamp` | Unix time in milliseconds when the webhook was signed |
| `X-Webhook-Signature` | hex HMAC-SHA256 of `<X-Webhook-Timestamp>.<raw request body>` |
| `x-webhook-version` | the version selected for the endpoint (e.g. `2026-01-01`) |

The HMAC key is the **client secret of your Payment Gateway API key**. If you reset the key, webhooks are signed with the new secret from the next delivery.

```javascript
const crypto = require('crypto');

// rawBody: the request body exactly as received (string/Buffer), before JSON parsing
function verifyBbpsWebhook(rawBody, headers, clientSecret) {
  const timestamp = headers['x-webhook-timestamp'];
  const received = headers['x-webhook-signature'] || '';
  const expected = crypto
    .createHmac('sha256', clientSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return received.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}
```

Full payloads for every event are in `references/REFERENCE.md`.

---

### Wallet — Balance and Ledger

Use `GET /agent/{agentId}/wallet/balance` to check available balance (in INR; can be negative on the shortfall/postfunding model). Use `POST /agent/{agentId}/wallet/ledger` for paginated reconciliation history. Note: `{agentId}` here is the Agent Institution ID (e.g. `AI15`), not the channel-level `agent_id` used in bill fetch/payment. Full schemas in `references/REFERENCE.md`.

---

## 6. Key Rules

- **Branch on the HTTP status of bill fetch and bill payment requests** - `202 ACCEPTED` is not final, so poll. `200 OK` (synchronous responses enabled) is final, so read `data.status` and `data.result` and do not poll. Always handle both.
- **Use a client timeout of at least 30 seconds for bill fetch and bill payment requests** - with synchronous responses enabled, the call waits for the final result before responding. Never resend a bill payment request after a timeout; poll the bill payment status API instead.
- **Use exponential backoff when polling** — 5s → 15s → 30s → 1 min → 3 min intervals.
- **Check flow before calling bill fetch** — for `DIRECT_PAY` billers (both `fetch_requirement` and `support_bill_validation` = `NOT_SUPPORTED`), skip bill fetch entirely and go directly to bill payment. Calling bill fetch for these billers returns a validation error.
- **Echo back biller data** — the bill payment request must include `biller_response`, `bill_details`, and `additional_info` exactly as received from the fetch status response.
- **`payment_information` is required** — pass payment instrument details as `tag[]` with the appropriate fields for the payment mode (e.g. `VPA` for UPI, `CardNum`+`AuthCode` for card, `IFSC`+`AccountNo` for bank transfer).
- **`payment_method` requires three flags** — always include `quick_pay`, `split_pay`, and `off_us_pay` (typically all `"No"`).
- **`amount.amt.currency` is the numeric INR code** — use `"356"`, not `"INR"`.
- **`bill_details.biller.id` is required** — include the biller ID in the payment request alongside the customer params.
- **Amount is in rupees** — use decimal notation: `"1200.00"`, not paise. This applies to all amount fields in bill fetch response, bill payment request, and bill payment response.
- **`bill_fetch_ref_id` links fetch to payment** — the `ref_id` from bill fetch becomes `bill_fetch_ref_id` in bill payment and all subsequent calls.
- **Poll bill payment on `message`, not `data.status`** - terminal conditions are `message = "Payment successful"` or `"Payment failed"`. There is no `data.status` field in the payment status poll response.
- **Ticket is post-payment** — `txn_reference_id` in the ticket raise must reference a real completed transaction.
- **Disposition must use a code** — use D11–D32 codes in the `disposition` field; free-text values like `COMPLAINT` are not accepted.
- **All APIs rate limited** — 100 requests per 60 seconds. Exceeding returns HTTP 429.
- **Cache biller logos** — call `GET /v1/billers/{biller_id}/logo` once per biller and cache `logo_url`. Treat HTTP 404 as "no logo" and show a placeholder.
- **Verify BBPS webhooks with the raw body** — compute the HMAC over `<X-Webhook-Timestamp>.<raw body>` with your Payment Gateway client secret, before JSON parsing. Respond with HTTP 2xx quickly and do the processing asynchronously.
- **Webhooks complement polling, they do not replace it** — keep the status APIs as the fallback when a webhook is late or missing, and process each `webhook_id` + `status` only once, because retries can deliver the same webhook again.
- **Wallet `agentId` is the institution ID** — the `{agentId}` path parameter in wallet APIs is the Agent Institution ID (e.g. `AI15`), not the channel-level `agent_id` used in bill fetch and payment requests.