package companionai;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.minecraft.core.HolderLookup;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.ListTag;
import net.minecraft.nbt.Tag;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.saveddata.SavedData;

/**
 * Persistent queue of companions waiting to respawn at their owner.
 *
 * <p>Stored in the overworld's data storage under {@code companion_ai_respawns}, so a death
 * that happens right before the world is paused or closed is not lost (the 23:54:12 death in
 * the 2026-12-29 log was lost when the world paused 6 s later). Due times are wall-clock
 * milliseconds: pausing the world does not stop the clock, so a pending respawn fires on the
 * first server tick after resume/world load as long as the owner is online.
 */
public final class PendingRespawns extends SavedData {
    private static final String DATA_NAME = "companion_ai_respawns";
    private static final String TAG_ENTRIES = "Entries";

    /** One pending respawn: owner UUID, dimension id, wall-clock due time in ms. */
    public record Entry(UUID owner, String dimension, long dueAtMs) {
    }

    private final Map<UUID, Entry> entries = new HashMap<>();

    public static PendingRespawns get(MinecraftServer server) {
        ServerLevel overworld = server.overworld();
        return overworld.getDataStorage().computeIfAbsent(
                new SavedData.Factory<>(PendingRespawns::new, PendingRespawns::load, null),
                DATA_NAME);
    }

    public void schedule(UUID owner, String dimension, long dueAtMs) {
        this.entries.put(owner, new Entry(owner, dimension, dueAtMs));
        this.setDirty();
    }

    /** Entries whose due time has passed; they stay in the queue until the owner is online. */
    public List<Entry> due(long nowMs) {
        List<Entry> found = new ArrayList<>();
        for (Entry entry : this.entries.values()) {
            if (entry.dueAtMs() <= nowMs) {
                found.add(entry);
            }
        }
        found.sort((a, b) -> a.owner().compareTo(b.owner()));
        return found;
    }

    public void remove(UUID owner) {
        if (this.entries.remove(owner) != null) {
            this.setDirty();
        }
    }

    public boolean isEmpty() {
        return this.entries.isEmpty();
    }

    @Override
    public CompoundTag save(CompoundTag tag, HolderLookup.Provider provider) {
        ListTag list = new ListTag();
        List<Entry> sorted = new ArrayList<>(this.entries.values());
        sorted.sort((a, b) -> a.owner().compareTo(b.owner()));
        for (Entry entry : sorted) {
            CompoundTag item = new CompoundTag();
            item.putUUID("Owner", entry.owner());
            item.putString("Dimension", entry.dimension());
            item.putLong("DueAtMs", entry.dueAtMs());
            list.add(item);
        }
        tag.put(TAG_ENTRIES, list);
        return tag;
    }

    private static PendingRespawns load(CompoundTag tag, HolderLookup.Provider provider) {
        PendingRespawns data = new PendingRespawns();
        ListTag list = tag.getList(TAG_ENTRIES, Tag.TAG_COMPOUND);
        for (int i = 0; i < list.size(); i++) {
            CompoundTag item = list.getCompound(i);
            if (!item.hasUUID("Owner")) {
                continue;
            }
            UUID owner = item.getUUID("Owner");
            String dimension = item.getString("Dimension");
            long dueAtMs = item.getLong("DueAtMs");
            data.entries.put(owner, new Entry(owner, dimension, dueAtMs));
        }
        return data;
    }
}
