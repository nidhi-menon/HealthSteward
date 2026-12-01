# Consent wording versions

The exact text shown beside the waitlist form. `consent_version` stored with each signup
refers to one of these. Never edit a published version: add a new one (and add its id to
`KNOWN_CONSENT_VERSIONS` or `ANSWER_CONSENT_VERSIONS` in `src/index.js` and to the signup script).

## 2026-11-28-v2 (not yet published)

A required checkbox:

> I'm 18 or older and get or manage healthcare in the US

Under the button:

> In development. Joining means occasional emails about the app. Ask to be removed anytime.
> Privacy notice

## answers-2026-11-28-v1 (not yet published)

A required checkbox for the optional questions, unticked by default:

> I agree to HealthSteward collecting my answers, including my role and doctor and portal
> counts, and linking them to my email, to understand care needs, plan the app and pricing, and
> contact early users.

Directly under the checkbox:

> We don't share these answers. Withdraw anytime at contact@healthstewardai.com. Consumer
> health data privacy policy

If the questions, uses or recipients change, add a new version and update the health data
privacy policy first.
