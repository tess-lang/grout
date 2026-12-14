# Vendored Linux Compile-Time Headers for GLFW 3.4

Minimal X11, xkbcommon, and Wayland protocol headers required at **compile time** to build GLFW 3.4 (`_GLFW_X11=1`, `_GLFW_WAYLAND=1`) on Linux hosts without system `libx11-dev` / `libwayland-dev` / `libxkbcommon-dev` packages.

At **runtime**, GLFW 3.4 dynamically loads `libX11.so.6`, `libwayland-client.so.0`, `libxkbcommon.so.0`, and `libvulkan.so.1` via `dlopen` (zero link-time dependencies).

## Provenance & Licenses
- X11 & xkbcommon headers: MIT/X11-licensed headers extracted from `allyourcodebase/x11-headers` (`947022308236478b13fd39b638bf8a2264725751`).
- Wayland & wayland-protocols headers: MIT-licensed headers extracted from `allyourcodebase/wayland-headers` (`1bcb1200b5fa17ef9ff603f66817e72c170342c1`).
