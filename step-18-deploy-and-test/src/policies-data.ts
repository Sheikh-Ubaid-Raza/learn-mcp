export interface SeedPolicyDoc {
  documentId: string;
  title: string;
  content: string;
}

export interface CompanyPolicyBundle {
  orgId: string;
  companyName: string;
  documents: SeedPolicyDoc[];
}

export const STOCKROOM_DEMO_ORG = "org_demo_stockroom";
export const BETA_WHOLESALE_ORG = "org_beta_wholesale";

export const SAMPLE_PRODUCT_DESCRIPTIONS: Record<string, string> = {
  prod_printer:
    "High-speed 80mm thermal receipt printer with USB and Ethernet ports for retail checkout counters.",
  prod_paper:
    "Case of 50 BPA-free 80mm thermal receipt paper rolls for point-of-sale printers.",
  prod_scanner:
    "Handheld 1D and 2D wireless barcode scanner for fast inventory and checkout scanning.",
  prod_scale:
    "Stainless-steel digital parcel scale up to 50 kg for warehouse and dispatch stations.",
  prod_labels:
    "Roll of 1,000 weather-resistant adhesive shipping labels for thermal label printers.",
  prod_boxes:
    "Bundle of 25 heavy-duty double-wall corrugated cardboard boxes for parcel shipping.",
  prod_router:
    "Business dual-WAN router with automatic 4G failover to keep point-of-sale terminals online.",
  prod_tape:
    "Pack of 12 clear acrylic carton-sealing packing tape rolls for warehouse fulfillment.",
};

/**
 * Default policy set for a standard Stockroom distributor tenant (15% max new-customer discount).
 */
export function buildPrimaryPolicies(): SeedPolicyDoc[] {
  return [
    {
      documentId: "discounts.md",
      title: "Sales Discount Policy",
      content: [
        "# Sales Discount Policy",
        "1. Sales reps may grant up to a 15% discount to a new customer on their first order without manager approval.",
        "2. Repeat customers ordering 20 or more units in a single invoice qualify for a 10% volume rebate.",
        "3. Any discount above 15% requires written sign-off from the regional sales manager before invoicing.",
      ].join("\n"),
    },
    {
      documentId: "returns.md",
      title: "Returns and Refunds Policy",
      content: [
        "# Returns and Refunds Policy",
        "1. Unopened hardware and packaging supplies may be returned within 30 days of delivery for a full refund.",
        "2. Opened items that are not defective incur a 15% restocking fee and must include all original accessories.",
        "3. Defective thermal printers or barcode scanners are replaced free of charge within 90 days of purchase.",
      ].join("\n"),
    },
    {
      documentId: "credit-terms.md",
      title: "Credit and Payment Terms",
      content: [
        "# Credit and Payment Terms",
        "1. Approved business accounts receive Net 30 payment terms from the invoice date.",
        "2. New customers without credit history must pay 50% upfront deposit and the balance on delivery.",
        "3. Invoices overdue by more than 15 days pause new shipments until the balance is settled.",
      ].join("\n"),
    },
  ];
}

/**
 * Stricter policy set for Beta Wholesale (5% max new-customer discount, 14-day return window).
 */
export function buildSecondaryPolicies(): SeedPolicyDoc[] {
  return [
    {
      documentId: "discounts.md",
      title: "Beta Wholesale Discount Policy",
      content: [
        "# Beta Wholesale Discount Policy",
        "1. Sales reps may grant at most a 5% discount to a new customer on their first order; anything higher requires director approval.",
        "2. Volume rebates apply only on quarterly contracts exceeding $10,000 in hardware.",
        "3. Clearance consumables and paper rolls are strictly excluded from all promotional markdowns.",
      ].join("\n"),
    },
    {
      documentId: "returns.md",
      title: "Beta Wholesale Returns Policy",
      content: [
        "# Beta Wholesale Returns Policy",
        "1. Unopened items may be returned within 14 days of delivery with a valid receipt.",
        "2. Opened consumables such as paper rolls and adhesive labels are final sale and cannot be returned.",
        "3. Damaged shipments must be reported within 48 hours with photos of the outer carton.",
      ].join("\n"),
    },
    {
      documentId: "credit-terms.md",
      title: "Beta Wholesale Credit Terms",
      content: [
        "# Beta Wholesale Credit Terms",
        "1. Standard wholesale accounts are billed Net 15 from the dispatch date.",
        "2. First-time buyers must pay 100% upfront by bank transfer before dispatch.",
        "3. Late payments accrue a 2% monthly finance charge after the due date.",
      ].join("\n"),
    },
  ];
}

export const DEFAULT_POLICY_BUNDLES: CompanyPolicyBundle[] = [
  {
    orgId: STOCKROOM_DEMO_ORG,
    companyName: "Stockroom Demo",
    documents: buildPrimaryPolicies(),
  },
  {
    orgId: BETA_WHOLESALE_ORG,
    companyName: "Beta Wholesale",
    documents: buildSecondaryPolicies(),
  },
];
