# Phase 0 — Cross-Platform Compatibility Report (Windows 10/11 vs Linux)

**Verification Honesty Statement**:  
- **Linux**: Verified directly in container runtime (Python 3 stdlib + `unittest` + live Node preview) for OS interfaces, `/proc/net/dev`, `ip`, `ss`, `/etc/resolv.conf`, HTTP/API parity, and offline parser tests. Physical Wi-Fi (`nmcli`/`iw`) and powered BlueZ (`bluetoothctl scan`) require physical wireless/BT hardware outside the container.
- **Windows 10/11**: **NOT executed in this container** (no Windows host available here). Windows code (`wlanapi.dll`, localized `netsh` EN/FR/DE/ES/UK/KA + `WlanProfile` XML fallback, `SendARP`, `Get-NetAdapterStatistics`, WinINet Registry, WinRT BLE) is statically audited and verified against offline EN/UK fixtures; CI (`windows-latest`) & joint desktop testing validate live Windows execution.

---

## 1. Platform Capability & Parity Matrix (Post-Remediation)

| Capability | Windows 10/11 (Python `server.py`) | Linux (Python `server.py`) | Container Node Preview (`lib/network.js`) | Post-Fix Notes |
|---|---|---|---|---|
| **Native / OS Collectors** | `ctypes` (`iphlpapi.dll`, `wlanapi.dll`, `winreg`), `netsh`, PowerShell 5.1 | `/proc/net/*`, `ip`, `ss`, `nmcli`, `iw`, `resolvectl`, `ufw`/`nft`/`firewall-cmd`, `bluetoothctl` | Real `os.networkInterfaces()`, `/proc/net/dev`, `ip`, `ss`, `nmcli`/`iw` (zero mock fallbacks) | Linux parity implemented; non-mocked `unavailable` state when radio is absent. |
| **Subnet & ARP Discovery** | `iphlpapi.SendARP` + `arp -a` + SSDP (`NoRedirect`) + TCP 27 ports | UDP probe + `/proc/net/arp` + `ip neigh` + SSDP (`NoRedirect`) + TCP | Same `/22`–`/30` subnet-aware discovery (`1026`-addr cap; `/24` scope for `/16`) | Fixed previous hardcoded `/24` (`[:254]`) truncation. |
| **Active Wi-Fi Spectrum Scan** | `wlanapi.WlanScan` (`ctypes`) + `netsh wlan show networks mode=bssid` | `nmcli` + **`iw dev <iface> scan` fallback** | Same non-mocked `nmcli` / `iw` fallback | Returns clean empty list when wireless radio is absent. |
| **Firewall & Proxy Inspection** | `netsh advfirewall show allprofiles state` + `winreg` Internet Settings | **`ufw` / `nft` / `firewall-cmd` + `HTTP_PROXY`/`HTTPS_PROXY` env checks** | Same real OS checks (`network.js`) | Hardcoded `'ok'` mocks completely removed. |
| **DNS Inspection & Switch Commands** | `Get-DnsClientServerAddress` + sanitized PowerShell snippets | `/etc/resolv.conf` + **`resolvectl status` upstream extraction** + escaped `nmcli` | Same + DoH/UDP timing | Handles systemd-resolved stubs (`127.0.0.53`) and single-quote command safety. |
| **Traffic Counters & Connections** | **`Get-NetAdapterStatistics`** + `Get-NetTCPConnection` (loopback filtered) | `/proc/net/dev` + `ss -tnp` (filters `127.*`, `::1`, `::ffff:127.*`) | Same real counters & loopback filter | Eliminated fragile `MIB_IF_ROW2` raw byte-stride math and `::ffff:127.*` leak. |
| **Bluetooth / BLE Discovery** | PowerShell 5.1 WinRT `BluetoothLEAdvertisementWatcher` (RSSI + risk) | **`bluetoothctl show` powered check + active `--timeout 2 scan on` + `info` RSSI** | Matches WinRT & BlueZ active scan | Gracefully reports `bluez_unavailable` / `winrt_unavailable` without radio. |

---

## 2. Localization & OS String Coverage
- **100% Trilingual Parity (`EN` / `KA` / `UK`)**: Zero Russian strings anywhere in code or documentation (enforced by automated test).
- **Windows `netsh` Localization**: Profile password & interface parsers explicitly support `EN`, `FR`, `DE`, `ES`, `UK`, and `KA`, plus an XML `<keyMaterial>` fallback (`WlanProfile`) for extra resilience.
- **Known Hardware-Test Targets**: Real physical Windows `10`/`11` (WinRT BLE + `wlanapi` + `Location Services`) and physical Linux Wi-Fi/BlueZ hardware scans remain ready for your joint real-hardware verification pass.
