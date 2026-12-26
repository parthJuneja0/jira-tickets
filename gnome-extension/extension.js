/* exported init */
const { Gio, St } = imports.gi;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Me = imports.misc.extensionUtils.getCurrentExtension();

// This folder is linked into GNOME's extensions folder, so find the real one.
function switchScript() {
    const info = Me.dir.query_info('standard::*', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    const real = info.get_is_symlink()
        ? Me.dir.get_parent().resolve_relative_path(info.get_symlink_target()) : Me.dir;
    return real.get_parent().get_child('switch.sh').get_path();
}

class Extension {
    enable() {
        this._item = new PopupMenu.PopupSwitchMenuItem('Jira Autopilot', false);
        const icon = new St.Icon({ icon_name: 'emblem-system-symbolic', style_class: 'popup-menu-icon' });
        this._item.insert_child_below(icon, this._item.label);
        this._item.connect('toggled', (_item, on) => this._run(on ? 'on' : 'off'));
        // Keep the menu open, so the switch can be seen moving.
        this._item.activate = () => {
            if (this._item._switch.mapped)
                this._item.toggle();
        };

        // Above the block that holds Settings, Lock and Power Off.
        const { menu, _system: system } = Main.panel.statusArea.aggregateMenu;
        const position = menu._getMenuItems().indexOf(system.menu);
        menu.addMenuItem(this._item, position < 0 ? undefined : position);

        this._menu = menu;
        this._openId = menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._run('status');
        });
        this._run('status');
    }

    disable() {
        this._menu.disconnect(this._openId);
        this._item.destroy();
        this._item = null;
        this._menu = null;
    }

    // Runs switch.sh and shows the state it reports, so the switch never claims more than is true.
    _run(command) {
        const id = this._latest = (this._latest ?? 0) + 1;
        const show = (state, error) => {
            if (!this._item || id !== this._latest)
                return;
            if (state === 'on' || state === 'off')
                this._item.setToggleState(state === 'on');
            if (error)
                Main.notifyError('Jira Autopilot', error);
        };
        try {
            const process = Gio.Subprocess.new([switchScript(), command],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            process.communicate_utf8_async(null, null, (p, result) => {
                try {
                    const [, out, err] = p.communicate_utf8_finish(result);
                    if (p.get_successful()) {
                        show(out.trim());
                    } else {
                        show(null, err.trim() || 'Could not change the setting.');
                        this._item && this._run('status');
                    }
                } catch (e) {
                    show(null, e.message);
                }
            });
        } catch (e) {
            show('off', e.message);
        }
    }
}

function init() {
    return new Extension();
}
