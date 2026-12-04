package com.pydroid3.web;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PydroidBridge")
public class PydroidBridgePlugin extends Plugin {
    @Override
    public void load() {
        super.load();
        if (getActivity() instanceof MainActivity) {
            ((MainActivity) getActivity()).registerBridgeInterfaceForBridge(getBridge());
        }
    }
}
