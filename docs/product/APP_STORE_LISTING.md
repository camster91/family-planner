# App Store listing draft

Prepared 2026-12-24 next to `PLAY_STORE_LISTING.md`, from the code on `main` at
`ee0dc107`. Nothing here is submitted. Cameron owns the App Store Connect
account, every form answer and the submit step (`AGENTS.md`, "Approval
boundaries").

Bundle ID: `com.ashbi.familyplanner`. The iPhone app loads
`https://family.ashbi.ca`, the same live app as Android.

## Listing text

| Field | Limit | Draft |
|---|---|---|
| Name | 30 | `Herewoven: Family Organizer` (27) |
| Subtitle | 30 | `Chores, calendar, meals, lists` (30) |
| Promotional text | 170 | `One calm board for the whole household: chores, calendar, dinner and groceries, on your phone or on the fridge.` (111) |
| Keywords | 100 | `family,chores,kids,calendar,groceries,meal,planner,shared,household,routine,shopping,list,fridge` (96) |
| Category | | Lifestyle; second: Productivity |
| Price | | Free, no in-app purchases |
| Support URL | | `https://herewoven.com` until a support page exists |
| Privacy URL | | `https://herewoven.com/privacy` |

**Description:** use the English and Spanish text in `PLAY_STORE_LISTING.md`
section 1. It fits Apple's 4,000-character limit and names no other store. Do
not add prices, "beta" or anything that is turned off in production.

## Screenshots

Apple needs one iPhone set and, because the app also runs on iPad, one 13-inch
iPad set. Between 1 and 10 images each, no transparency (Apple's screenshot
page, read 2026-12-24).

```bash
npm run dev:d1                                            # terminal 1
npm run play:screenshots -- --only iphone --only ipad     # terminal 2
```

| Set | Size | Screens |
|---|---|---|
| iphone | 1206 x 2622 | today, calendar, chores (parent), chores (kid), lists, meals |
| ipad | 2064 x 2752, fridge board 2752 x 2064 | the same six, plus the fridge board |

Upload order: today, chores (kid), calendar, meals, lists, fridge board. Look at
every image first. The names shown are made up.

## Notes for the reviewer (draft)

> Herewoven is a shared organizer for one household. Sign in with the demo
> parent account in the sign-in fields. It opens a made-up household. Everything
> is free. Account deletion is in Settings, Privacy & data. The app keeps
> working without the camera or photo permissions; photos are optional.

Create a made-up demo household for the review. Never share a real family's
account, and keep the password in App Store Connect only.

## Before submitting

1. **"Just a website" risk.** Apple's rule 4.2 asks for more than a repackaged
   website, and this app shows the live web app. The native parts today are the
   share sheet, the offline screen and the privacy cover in the app switcher.
   Expect a possible rejection on the first try. Google Play first is the safer
   order.
2. **Voice button on iPhone.** The iPhone app has no microphone permission, so
   the Assistant's microphone button will probably answer "not allowed" there. Hide it
   on iPhone or add the permission text before review.
3. **Age and children.** Do not pick Apple's Kids category: it is for apps made
   for children and needs a parent check in front of every outside link. Answer the age questions from
   what the app does (family chat is off for new households).
4. **Signed build.** Run `npx cap sync ios` first (it moves the Swift package
   from Capacitor 8.5.3 to the installed 8.7.1), then archive in Xcode with
   Cameron's Apple team. Version is `1.0` build `1` in the Xcode project.
5. **Phone test.** Install the TestFlight build on an iPhone and an iPad: sign
   in, add a chore, add a photo, go offline and back, open the app switcher.
