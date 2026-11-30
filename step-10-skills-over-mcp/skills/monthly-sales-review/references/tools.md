# The tools a sales review uses

| Tool | Useful inputs | Gives you |
| --- | --- | --- |
| `get_sales_summary` | `by` (`month`, `product`, `customer`), `months` (1 to 24), `limit` (1 to 50) | Rows with `revenue`, and `totalRevenue` for the whole period (even if `limit` hides rows) |
| `list_orders` | `from`, `to` (dates as `YYYY-MM-DD`), `customerId`, `productId`, `limit`, `cursor` | Orders newest first, with customer, number of items and total; `nextCursor` when there are more |
| `list_customers`, `list_products` | `search`, `limit` | The ids that `list_orders` and `create_order` need |
| `get_company_settings` | none | Currency, the month the fiscal year starts, and the sales threshold |
| `answer_business_question` | `question` (ten named questions), `months`, `limit` | A fixed report, for example `repeat_customers` or `new_customers_per_month` |

## Notes

- `months` counts back from the company's **last order**, so "1" means the most recent month of data.
- Totals add up from order lines (quantity times the price paid on that line).
- `list_orders` pages with a cursor: give back exactly the `nextCursor` you received, with the same filters.
- A customer id or product id that is not in this company is reported as "not found", the same as one that does not exist.
