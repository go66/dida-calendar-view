# Dida Calendar View Script

This is a userscript that runs on the Dida web app.

It adds a custom read-only calendar view to the task list page, making it easier to browse tasks by date without modifying or writing any data back to Dida.

## Before You Start

1. Install the Tampermonkey userscript extension.
2. Import `dida-calendar.user.js` from this repository into the extension.
3. Sign in to the Dida web app.

## How to Use

1. Open the Dida task list page. Entering the "All" list directly is recommended.
2. An "Open Calendar" button (`打开日历`) will appear in the bottom-right corner of the page.
3. After clicking "Open Calendar", the script will scan the current task list and generate a read-only calendar view.
4. You can switch months using "Previous Month / Today / Next Month" (`上月 / 今天 / 下月`), and click "Refresh" (`刷新`) to fetch the latest data from the current list again.
5. After clicking a task in the calendar, the script will try to jump back to that task's original location in Dida.
6. Click "Close Calendar" (`关闭日历`) to exit the calendar view.

## Notes

- This script only works on task list pages in the Dida web app.
- Tasks with a recognized date will appear under the corresponding calendar day.
- Tasks whose date cannot be resolved will appear in the "Unscheduled" area (`未定日期`).
- This is a read-only view and does not support editing tasks directly from the calendar.
