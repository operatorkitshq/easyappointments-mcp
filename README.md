# Easy!Appointments MCP

Run your booking calendar from Claude. This MCP server connects Claude (Desktop, Code, or any MCP client) to **Easy!Appointments 1.4+** (self-hosted).

Ask things like:

- "What's on tomorrow, per therapist, with phone numbers?"
- "When is the next free 60-minute massage?"
- "Book Lena Weber (lena@example.com) for a haircut Friday at 10:30."
- "Move appointment 418 to Monday 14:00."
- "Block Sara's afternoon on the 12th."
- "How did bookings go last month: by service, weekday and busiest hours?"

## Install (one command)

You need Node.js 20+ and the API token (Easy!Appointments → Settings → Integrations → API).

**Claude Code**

```bash
claude mcp add easyappointments \
  -e EASYAPPOINTMENTS_URL=https://book.example.com \
  -e EASYAPPOINTMENTS_TOKEN=your-token \
  -- npx -y github:operatorkitshq/easyappointments-mcp
```

**Claude Desktop**: download `easyappointments-mcp.mcpb` from the [latest release](https://github.com/operatorkitshq/easyappointments-mcp/releases/latest) and double-click it. Or add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "easyappointments": {
      "command": "npx",
      "args": ["-y", "github:operatorkitshq/easyappointments-mcp"],
      "env": {
        "EASYAPPOINTMENTS_URL": "https://book.example.com",
        "EASYAPPOINTMENTS_TOKEN": "your-token",
        "OPERATORKITS_LICENSE_KEY": "optional, for Pro tools"
      }
    }
  }
}
```

## Tools

| Tool | Plan | What it does |
|---|---|---|
| `ea_list_services` | Free | Services with duration, price, providers |
| `ea_list_providers` | Free | Staff, their services and working hours |
| `ea_list_appointments` | Free | Appointments in a date range |
| `ea_get_appointment` | Free | One appointment with customer |
| `ea_find_customer` | Free | Search customers |
| `ea_check_availability` | Free | Free times for a service on a day |
| `ea_licence_status` | Free | Is Pro active? |
| `ea_book_appointment` | Pro | Book at a free time, creates the customer if new |
| `ea_reschedule_appointment` | Pro | Move to a new free time |
| `ea_cancel_appointment` | Pro | Cancel |
| `ea_block_time` | Pro | Block a provider's time |
| `ea_next_free_slots` | Pro | Next N free times across days and providers |
| `ea_daily_agenda` | Pro | A day per provider: appointments, contacts, gaps |
| `ea_booking_report` | Pro | Bookings and revenue by service, provider, weekday, hour |

## Pro licence

The read tools are free forever. Pro unlocks booking and the workflows: **$9/month**, cancel anytime.

**[Get Easy!Appointments MCP Pro →](https://buy.polar.sh/polar_cl_RsUFhrLGLaQDM9BsC9Kopiv2knjXEYrRRFxHX2xwrcf)**

You receive a licence key by email right after paying. Add it as `OPERATORKITS_LICENSE_KEY`. The key is checked once a day; the server keeps working offline for up to 7 days.

## Settings

| Variable | Required | |
|---|---|---|
| `EASYAPPOINTMENTS_URL` | yes | Your booking site address |
| `EASYAPPOINTMENTS_TOKEN` | yes | API token |
| `OPERATORKITS_LICENSE_KEY` | for Pro | Licence key from your purchase |
| `EASYAPPOINTMENTS_READ_ONLY` | no | `true` hides every tool that changes data |

## Safety

- Every booking and move is checked against real availability first; Claude is told to confirm before cancelling.
- Read-only mode for front-desk screens or cautious setups.
- Your token stays on your machine. The only other call is the daily licence check to Polar (only the licence key is sent).

## Support

Open an issue on GitHub. Not affiliated with the Easy!Appointments project.
