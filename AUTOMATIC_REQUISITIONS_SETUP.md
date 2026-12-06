# Automatic requisitions setup

## Workflow added

- Procurement, Business Ops Managers, and IT Admins maintain one active monthly list and one active quarterly list per nest.
- A daily Vercel cron generates monthly requisitions during each month and quarterly requisitions during January, April, July, and October. Database uniqueness prevents a second requisition for the same nest and period.
- Nest quartermasters and leads can view the expected items. Quartermasters can add one-off items from their assigned team catalogue while the requisition is open.
- The nest submits the period requisition for review. Finance, Business Ops Managers, and IT Admins can approve it or return it with a note.
- Procurement sends an approved requisition to the nest. This creates an `ordered` record in the existing purchase-request tables. Quartermasters receive it through the current shipment receipt workflow; receipt continues to update that nest's stock balance and movement history.
- Emails go to relevant nest, country, and regional users. Failed sends are queued for retry by the daily cron.

## Activate it

1. Apply `supabase/migrations/202612060001_automatic_requisitions.sql` to the current Supabase project.
2. Add `CRON_SECRET` as a Vercel environment variable. Use a long random value. Vercel sends this value as the bearer token when it runs the scheduled endpoint.
3. Confirm the deployed environment already has `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and `NEXT_PUBLIC_APP_URL` configured. `NEXT_PUBLIC_APP_URL` should be the production application URL, such as `https://consumables-bridge.adelwaregroup.com`.
4. Deploy the repository changes. `vercel.json` schedules `/api/cron/automatic-requisitions` daily at 00:05 UTC. On 1 January, 1 April, 1 July, or 1 October, the quarterly list generates along with the monthly list.
5. Open **Procurement → Automatic requisitions**, select a nest, build its monthly and/or quarterly list, and save it as active. The schedule creates future requisitions; it does not backfill earlier periods.

The cron endpoint is protected by `CRON_SECRET`. Email delivery uses the existing verified Resend sender. This implementation has not been deployed or connected to the production Supabase project yet.
