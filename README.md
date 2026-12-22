<a name="readme-top"></a>

<!-- PROJECT LOGO -->
<br />
<div align="center">

<h3 align="center">LocalToDo</h3>

  <p align="center">
    A single-user, self-hosted task manager for desktop and mobile browsers.
    <br />
  </p>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About The Project</a>
      <ul>
        <li><a href="#built-with">Built With</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
        <li><a href="#disposable-testing-on-a-mac">Disposable testing on a Mac</a></li>
        <li><a href="#self-host">Self-host</a></li>
      </ul>
    </li>
    <li>
      <a href="#usage">Usage</a>
      <ul>
        <li><a href="#everyday-use">Everyday use</a></li>
        <li><a href="#import-from-remember-the-milk">Import from Remember The Milk</a></li>
        <li><a href="#create-tasks-through-the-api">Create tasks through the API</a></li>
      </ul>
    </li>
    <li>
      <a href="#development">Development</a>
      <ul>
        <li><a href="#tests">Tests</a></li>
        <li><a href="#release-version">Release version</a></li>
      </ul>
    </li>
    <li><a href="#license">License</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->

## About The Project

LocalToDo is a single-user, self-hosted task manager for desktop and mobile browsers. All browsers use the same server-side SQLite database.

![LocalToDo screenshot](https://www.spokenlikeageek.com/wp-content/uploads/2026/12/SCR-20261207-hpbo-scaled.png)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Built With

- [Node.js](https://nodejs.org/)
- [SQLite](https://sqlite.org/)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- GETTING STARTED -->

## Getting Started

### Prerequisites

Install Node.js 24 or later. Docker is optional for self-hosting.

### Installation

From the project directory, run:

```sh
npm start
```

Open [LocalToDo](http://127.0.0.1:3000). The default server listens on loopback. It creates its database in `data/localtodo.sqlite`.

### Disposable testing on a Mac

With Node.js 24 or later installed, run this from the project directory:

```sh
npm run sandbox
```

Open the URL printed in Terminal. Each run starts an empty database on a fresh localhost port, so you can use it alongside the regular instance. To test migration, import a copy of your RTM export into this instance. Press **Control-C** in Terminal when you're done. The server stops and removes the temporary database. Your original export stays where you saved it.

This mode isolates test data and restricts access to your Mac. It runs with your macOS user's permissions. Set `APP_PASSWORD` before launch if you also want a browser sign-in. Cleanup runs on normal stop, including Control-C. A forced kill or power loss can leave the temporary directory under the macOS temporary directory.

### Self-host

Run `npm start` as a persistent service on your host, or build the included Docker image. Put the app behind an HTTPS reverse proxy before using it over a network. Forward the Authorization header and set the proxy's request body limit to 128 MiB if you want to allow the full import size.

Set these environment variables in your service or container configuration:

| Variable        | Default                | Purpose                                                                                     |
| --------------- | ---------------------- | ------------------------------------------------------------------------------------------- |
| `APP_PASSWORD`  | Unset                  | Browser password. Required when binding beyond loopback. Set it behind a reverse proxy too. |
| `APP_USER`      | `localtodo`            | Browser username.                                                                           |
| `API_TOKEN`     | Unset                  | Optional separate bearer token for creating tasks.                                          |
| `APP_TIME_ZONE` | `Europe/London`        | IANA time zone for relative dates and completion-based repeats.                             |
| `DATA_DIR`      | `data/` in the project | Persistent writable directory for SQLite.                                                   |
| `HOST`          | `127.0.0.1`            | Bind address. The Docker image defaults to `0.0.0.0`.                                       |
| `PORT`          | `3000`                 | HTTP port.                                                                                  |

Example for an HTTPS proxy running on the same host, with `APP_PASSWORD` and optional `API_TOKEN` already exported in your shell:

```sh
docker build -t localtodo .
docker run -d --name localtodo --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v localtodo-data:/app/data \
  -e APP_PASSWORD -e API_TOKEN localtodo
```

Back up the database with SQLite's online backup command, or stop the service before copying the data directory.
Task attachments are included in the SQLite backup. Task Details accepts multiple files up to 20 MiB each, and PNG, JPEG, GIF, and WebP images have clickable previews. If you use a reverse proxy, its request size limit must also allow the files you want to upload.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE EXAMPLES -->

## Usage

### Everyday use

- Select one or more task checkboxes, then press **C** to complete, **1**, **2** or **3** to set priority, or **4** to clear priority. The selection toolbar provides the same actions for touch screens.
- Use **URLs** beside quick entry, then select **+** for each additional link. You can also paste space-separated links after the task title in Smart Add. In task details, edit each URL in its own box or use the link beneath it to open it.
- Select dated, active tasks and press **P** or choose **Postpone** in the toolbar. Pick a preset or enter an interval like `3 weeks`. **Shift+P** postpones by one day. Dates move from their existing due dates, with overdue results brought forward to today.
- Empty ordinary lists are hidden in the sidebar. Use **Show empty lists** to access them.
- Press **N** or **T** to focus quick entry and **/** to search. **Esc** closes task details.
- Use Smart Add with entries like `This is a test !1 #projects tom`. Use `!1`–`!3` for priority, `#Name` for an existing list or a tag, `*weekly` or `*after 3 days` for an interval repeat, and `// note text` for a note. Quote a multiword tag, for example `#"home repairs"`. Dates work either on their own or with `^`, including `tod`, `tom`, `next Friday`, `in 2 weeks`, and `YYYY-MM-DD`. Use a caret if a date could be mistaken for part of a list name. In task details, use `tod`, `tom` or `YYYY-MM-DD`.
- Smart Add suggests dates, priorities, list and tag names, and repeat intervals as you type. Use the arrow keys and Enter, press Tab to accept the first or highlighted option, or tap a suggestion.
- Choose **Every** to schedule from the current due date, or **After completion** to schedule from the day you check it off. Both support intervals in days, weeks, months, and years. With **Every**, weekly repeats can use a specific weekday and monthly repeats can use an ordinal weekday such as the second Thursday. Completing a recurring parent creates a new occurrence with a fresh copy of its subtasks.
- Use the built-in date views or create a Smart List combining search text, list, date, priority, and status. Relative dates update as the day changes.

### Import from Remember The Milk

1. In RTM, go to **Account settings → Export → Download Export** and keep the JSON file as your original backup. [RTM export help](https://www.rememberthemilk.com/help/answer/accounts-backup?hl=en-US)
2. Open **Import from RTM** in LocalToDo and select that JSON file. LocalToDo accepts RTM JSON exports up to 128 MiB (134,217,728 bytes).
3. Review the import report. It gives counts and flags unsupported repeat rules and Smart Lists. You can set replacement rules in task details and recreate filters in the Smart Lists section.

The import handles lists, open tasks, due dates, nested subtasks, notes, URLs, priorities, basic interval recurrence, and Smart Lists that use supported criteria joined with AND. It skips completed or trashed tasks, tasks in archived lists, and descendants of excluded tasks. It also deduplicates previously imported task IDs. This keeps existing LocalToDo tasks intact. Reimporting can restore missing URLs from older imports and newly supported repeat rules that were previously flagged for review. It is a one-way migration. Other advanced recurrence patterns, complex saved searches, precise due times, attachments, tags, and sharing are outside the import's supported fields. Numeric due timestamps are reduced to their UTC calendar dates.

### Create tasks through the API

Use `POST /api/tasks` with JSON and your `API_TOKEN`. The bearer token grants only task creation.

```sh
curl --fail-with-body https://todo.example.com/api/tasks \
  -H "Authorization: Bearer $API_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"title":"Renew passport","due":"tom"}'
```

The response is HTTP 201 with the new task, including its ID. If `title` is omitted, null, or blank, the task is named `Untitled`. You can send the reminder text in `notes` alone. Optional fields are `due` (date, `tod`, `tom`, or null), `listId` (defaults to `inbox`), `parentId`, `notes`, `urls` (array of URL strings), `url` (single URL), `tags` (array of strings), `priority` (0–3), and `recurrence` (for example, `{"mode":"after","unit":"week","interval":2}`). A subtask inherits its parent's list. List IDs are available in `GET /api/state` using the browser's Basic Auth credentials.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- DEVELOPMENT -->

## Development

### Tests

Run the model and migration regression tests with `npm test`.

### Release version

Update `version` in `package.json` for each release, or use `npm version patch --no-git-tag-version` for a patch release. The server shows the version below the app name and adds it to the stylesheet, script, and icon URLs. After restarting the service, reload an open tab normally and check the displayed version.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- LICENSE -->

## License

Distributed under the GNU General Public License v3.0. See [LICENSE](LICENSE) for more information.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTACT -->

## Contact

Bluesky - [@spokenlikeageek.com](https://bsky.app/profile/spokenlikeageek.com)

Mastodon - [@spokenlikeageek](https://techhub.social/@spokenlikeageek)

X - [@spokenlikeageek](https://x.com/spokenlikeageek)

Website - [https://spokenlikeageek.com](https://www.spokenlikeageek.com/tag/localtodo/)

Project link - [Github](https://github.com/williamsdb/LocalToDo)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ACKNOWLEDGMENTS -->

## Acknowledgments

None

<p align="right">(<a href="#readme-top">back to top</a>)</p>

[![](https://github.com/williamsdb/LocalToDo/graphs/contributors)](https://img.shields.io/github/contributors/williamsdb/LocalToDo.svg?style=for-the-badge)

![](https://img.shields.io/github/contributors/williamsdb/LocalToDo.svg?style=for-the-badge)
![](https://img.shields.io/github/forks/williamsdb/LocalToDo.svg?style=for-the-badge)
![](https://img.shields.io/github/stars/williamsdb/LocalToDo.svg?style=for-the-badge)
![](https://img.shields.io/github/issues/williamsdb/LocalToDo.svg?style=for-the-badge)

<!-- MARKDOWN LINKS & IMAGES -->
<!-- https://www.markdownguide.org/basic-syntax/#reference-style-links -->

[contributors-shield]: https://img.shields.io/github/contributors/williamsdb/LocalToDo.svg?style=for-the-badge
[contributors-url]: https://github.com/williamsdb/LocalToDo/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/williamsdb/LocalToDo.svg?style=for-the-badge
[forks-url]: https://github.com/williamsdb/LocalToDo/network/members
[stars-shield]: https://img.shields.io/github/stars/williamsdb/LocalToDo.svg?style=for-the-badge
[stars-url]: https://github.com/williamsdb/LocalToDo/stargazers
[issues-shield]: https://img.shields.io/github/issues/williamsdb/LocalToDo.svg?style=for-the-badge
[issues-url]: https://github.com/williamsdb/LocalToDo/issues
[license-shield]: https://img.shields.io/github/license/williamsdb/LocalToDo.svg?style=for-the-badge
[license-url]: https://github.com/williamsdb/LocalToDo/blob/master/LICENSE.txt
[linkedin-shield]: https://img.shields.io/badge/-LinkedIn-black.svg?style=for-the-badge&logo=linkedin&colorB=555
[linkedin-url]: https://linkedin.com/in/linkedin_username
[product-screenshot]: images/screenshot.png
[Next.js]: https://img.shields.io/badge/next.js-000000?style=for-the-badge&logo=nextdotjs&logoColor=white
[Next-url]: https://nextjs.org/
[React.js]: https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB
[React-url]: https://reactjs.org/
[Vue.js]: https://img.shields.io/badge/Vue.js-35495E?style=for-the-badge&logo=vuedotjs&logoColor=4FC08D
[Vue-url]: https://vuejs.org/
[Angular.io]: https://img.shields.io/badge/Angular-DD0031?style=for-the-badge&logo=angular&logoColor=white
[Angular-url]: https://angular.io/
[Svelte.dev]: https://img.shields.io/badge/Svelte-4A4A55?style=for-the-badge&logo=svelte&logoColor=FF3E00
[Svelte-url]: https://svelte.dev/
[Laravel.com]: https://img.shields.io/badge/Laravel-FF2D20?style=for-the-badge&logo=laravel&logoColor=white
[Laravel-url]: https://laravel.com
[Bootstrap.com]: https://img.shields.io/badge/Bootstrap-563D7C?style=for-the-badge&logo=bootstrap&logoColor=white
[Bootstrap-url]: https://getbootstrap.com
[JQuery.com]: https://img.shields.io/badge/jQuery-0769AD?style=for-the-badge&logo=jquery&logoColor=white
[JQuery-url]: https://jquery.com
