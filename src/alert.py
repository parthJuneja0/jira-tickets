"""Shows a desktop alert with link buttons and opens the one that is clicked.

Usage: alert.py TITLE BODY LABEL URL [LABEL URL ...]
notify-send only supports buttons from version 0.8, which Ubuntu 22.04 lacks.
"""
import subprocess
import sys

title, body, *rest = sys.argv[1:]
links = list(zip(rest[::2], rest[1::2]))

try:
    import gi
    gi.require_version("Notify", "0.7")
    from gi.repository import GLib, Notify
except (ImportError, ValueError):
    # No buttons without the library, so show the links as text instead.
    text = "\n".join([body] + [url.split("?")[0] for _, url in links])
    sys.exit(subprocess.call(["notify-send", "--app-name=Jira", "--", title, text]))

Notify.init("Jira")
loop = GLib.MainLoop()
alert = Notify.Notification.new(title, body, "dialog-information")


def open_link(_alert, _action, url):
    subprocess.Popen(["xdg-open", url])
    loop.quit()


# "default" is a click on the alert itself.
alert.add_action("default", "Open", open_link, links[0][1])
for number, (label, url) in enumerate(links):
    alert.add_action(f"link{number}", label, open_link, url)
alert.connect("closed", lambda _alert: loop.quit())
alert.show()
loop.run()
