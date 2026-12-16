# Review template and checks

Fill this in from tool results only. Replace every `<...>` with a value a tool
returned; delete a line rather than guessing.

```text
<Month> sales review — <company>
Revenue: <totalRevenue> <currency> from <orderCount> paid orders
Best product: <label> (<revenue>)
Best customer: <label> (<revenue>)
Worth knowing: <one measured pattern, for example average order value>
Against target: <above/below by amount>, or "no target set"
Recommendations:
1. <action> — because <tool result or cited policy line>
2. <action> — because <tool result or cited policy line>
```

## Checks before sending

- [ ] The month and the company are named, and the month came from the user or
      was stated as the current month.
- [ ] Revenue, order count, best product and best customer came from
      `get_sales_summary`, not from adding rows by hand.
- [ ] Any discount, return or credit rule is quoted with `search_sales_policy`'s
      `documentId` and line.
- [ ] Any "not covered" or `abstained` result is passed on as such.
- [ ] The review names no order, customer or product id that a tool did not
      return.
- [ ] Any composed dashboard used only approved block types and let the server
      fill every value from the caller's company.
- [ ] Nothing was written, sent or approved: the review is read-only.
