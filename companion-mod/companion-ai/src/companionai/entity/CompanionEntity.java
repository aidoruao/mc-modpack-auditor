package companionai.entity;

import companionai.entity.goal.CompanionCombatGoal;
import companionai.entity.goal.CompanionOrderGoal;
import companionai.entity.goal.CompanionWorkGoal;
import companionai.entity.goal.CompanionNeedsGoal;
import companionai.entity.goal.CompanionOrderGoal;
import companionai.entity.goal.HardcoreSelfPreservationGoal;
import companionai.sensor.SpatialSnapshot;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.core.HolderLookup;
import net.minecraft.core.component.DataComponents;
import net.minecraft.world.item.component.ItemAttributeModifiers;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.ListTag;
import net.minecraft.nbt.Tag;
import net.minecraft.world.Containers;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.SimpleContainer;
import net.minecraft.world.SimpleMenuProvider;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.PathfinderMob;
import net.minecraft.world.entity.ai.attributes.AttributeSupplier;
import net.minecraft.world.entity.ai.attributes.Attributes;
import net.minecraft.world.entity.ai.goal.FloatGoal;
import net.minecraft.world.entity.ai.goal.LookAtPlayerGoal;
import net.minecraft.world.entity.ai.goal.RandomLookAroundGoal;
import net.minecraft.world.entity.ai.navigation.PathNavigation;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.ChestMenu;
import net.minecraft.world.inventory.MenuType;
import net.minecraft.world.item.AxeItem;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.MaceItem;
import net.minecraft.world.item.ShieldItem;
import net.minecraft.world.item.SwordItem;
import net.minecraft.world.item.TridentItem;
import net.minecraft.world.level.Level;

/**
 * The companion: a player-sized PathfinderMob (20 HP, 0.32 movement speed, FOLLOW_RANGE 32).
 *
 * <p>Equipment is the standard {@link EquipmentSlot} set (main hand, off hand, head, chest,
 * legs, feet). Storage is a 27-slot {@link SimpleContainer} exposed through right-click and
 * persisted in NBT through {@link #addAdditionalSaveData}/{@link #readAdditionalSaveData}.
 * Items placed in the container that match an empty equipment slot (weapons, shields, armor)
 * are equipped automatically on the next 20-tick equipment pass.
 */
public class CompanionEntity extends PathfinderMob {
    public static final int INVENTORY_SIZE = 27;
    /** Scoreboard-style entity tag that enables the periodic [AI_COMPANION] snapshot log. */
    public static final String DEBUG_TAG = "companionai.debug";
    public static final String NBT_OWNER = "CompanionOwner";
    public static final String NBT_ORDER = "CompanionOrder";
    public static final String NBT_GUARD_ANCHOR = "CompanionGuardAnchor";
    public static final String NBT_INVENTORY = "CompanionInventory";

    public enum Order {
        FOLLOW,
        GUARD,
        HOLD
    }

    private final SimpleContainer companionInventory = new SimpleContainer(INVENTORY_SIZE);
    private UUID ownerUuid;
    private Order order = Order.FOLLOW;
    private BlockPos guardAnchor;
    private int equipCooldown;
    /** While gameTime is below this, autoEquipFromInventory skips weapons (set by /companion disarm). */
    private long autoEquipPausedUntilTick;
    private int metabolicCooldown;
    /** Goal instances kept for diagnostics (gate reasons in [AI_COMPANION]). */
    private HardcoreSelfPreservationGoal survivalGoal;
    private CompanionCombatGoal combatGoal;
    private CompanionWorkGoal workGoal;
    private CompanionOrderGoal orderGoal;
    private String cachedSnapshot;
    private long cachedSnapshotTick = Long.MIN_VALUE;

    // ----- survival parity (hunger / saturation / hydration / body temperature) -----
    public static final String NBT_HUNGER = "CompanionHunger";
    public static final String NBT_SATURATION = "CompanionSaturation";
    public static final String NBT_HYDRATION = "CompanionHydration";
    public static final String NBT_BODY_TEMP = "CompanionBodyTemp";
    public static final double MAX_HUNGER = 20.0;
    public static final double MAX_HYDRATION = 20.0;
    public static final double NORMAL_BODY_TEMP = 20.0;
    /** LSO scale: FROSTBITE 5, COLD 10, NORMAL 20, HOT 30, HEAT_STROKE 35 (verified with javap). */
    public static final double BODY_TEMP_MIN = -128.0;
    public static final double BODY_TEMP_MAX = 127.0;
    private double hunger = MAX_HUNGER;
    private double saturation = 5.0;
    private double hydration = MAX_HYDRATION;
    private double bodyTemp = NORMAL_BODY_TEMP;
    private double lastX;
    private double lastZ;
    private boolean movingLastPass;
    /** Game tick until which combat must not re-engage after a retreat (calm timer). */
    private long calmUntilTick;

    public CompanionEntity(EntityType<? extends CompanionEntity> entityType, Level level) {
        super(entityType, level);
        this.setPersistenceRequired();
    }

    public static AttributeSupplier.Builder createAttributes() {
        return PathfinderMob.createMobAttributes()
                .add(Attributes.MAX_HEALTH, 20.0)
                .add(Attributes.MOVEMENT_SPEED, 0.32)
                .add(Attributes.ATTACK_DAMAGE, 3.0)
                .add(Attributes.FOLLOW_RANGE, 32.0)
                .add(Attributes.ARMOR, 2.0);
    }

    /** Bounded navigation: see {@link BoundedGroundPathNavigation} (maxVisitedNodes &lt;= 512). */
    @Override
    protected PathNavigation createNavigation(Level level) {
        return new BoundedGroundPathNavigation(this, level);
    }

    @Override
    protected void registerGoals() {
        this.survivalGoal = new HardcoreSelfPreservationGoal(this);
        this.combatGoal = new CompanionCombatGoal(this);
        this.workGoal = new CompanionWorkGoal(this);
        this.orderGoal = new CompanionOrderGoal(this);
        this.goalSelector.addGoal(0, this.survivalGoal);
        this.goalSelector.addGoal(1, new FloatGoal(this));
        this.goalSelector.addGoal(2, new CompanionNeedsGoal(this));
        this.goalSelector.addGoal(3, this.combatGoal);
        this.goalSelector.addGoal(4, this.workGoal);
        this.goalSelector.addGoal(5, this.orderGoal);
        this.goalSelector.addGoal(6, new LookAtPlayerGoal(this, Player.class, 8.0F));
        this.goalSelector.addGoal(7, new RandomLookAroundGoal(this));
    }

    /** Right-click opens the companion's 27-slot inventory (3-row chest menu). */
    @Override
    protected InteractionResult mobInteract(Player player, InteractionHand hand) {
        if (!this.level().isClientSide) {
            player.openMenu(new SimpleMenuProvider(
                    (containerId, playerInventory, ignored) -> new ChestMenu(
                            MenuType.GENERIC_9x3,
                            containerId,
                            playerInventory,
                            this.companionInventory,
                            3),
                    this.getDisplayName()));
        }
        return InteractionResult.sidedSuccess(this.level().isClientSide);
    }

    @Override
    public void tick() {
        super.tick();
        if (this.level().isClientSide) {
            return;
        }
        if (--this.equipCooldown <= 0) {
            this.equipCooldown = 20;
            this.autoEquipFromInventory();
        }
        if (--this.metabolicCooldown <= 0) {
            this.metabolicCooldown = 20;
            this.metabolicPass();
        }
        if (this.tickCount % 20 == 0 && this.getTags().contains(DEBUG_TAG)) {
            SpatialSnapshot.captureAndLog(this, false);
        }
    }

    @Override
    public void die(DamageSource damageSource) {
        super.die(damageSource);
        if (!this.level().isClientSide) {
            Containers.dropContents(this.level(), this, this.companionInventory);
            this.companionInventory.clearContent();
            companionai.CompanionEvents.scheduleRespawn(this);
        }
    }

    // ----- starting kit ----------------------------------------------------------------

    /**
     * Minimal survival kit handed out on spawn/respawn so the needs goal and armed combat can
     * be observed before logistics (gathering/crafting) exists: 4 bread and 3 water bottles
     * (LSO purified water when the mod is installed, else a vanilla water potion).
     */
    public void giveStartingKit() {
        this.giveItem(new net.minecraft.world.item.ItemStack(net.minecraft.world.item.Items.BREAD, 4));
        var lsoWater = net.minecraft.core.registries.BuiltInRegistries.ITEM.getOptional(
                net.minecraft.resources.ResourceLocation.tryParse(companionai.compat.ModCompat.WATER_BOTTLE_ID));
        if (lsoWater.isPresent()) {
            this.giveItem(new net.minecraft.world.item.ItemStack(lsoWater.get(), 3));
        } else {
            this.giveItem(net.minecraft.world.item.alchemy.PotionContents.createItemStack(
                    net.minecraft.world.item.Items.POTION, net.minecraft.world.item.alchemy.Potions.WATER));
            this.giveItem(net.minecraft.world.item.alchemy.PotionContents.createItemStack(
                    net.minecraft.world.item.Items.POTION, net.minecraft.world.item.alchemy.Potions.WATER));
            this.giveItem(net.minecraft.world.item.alchemy.PotionContents.createItemStack(
                    net.minecraft.world.item.Items.POTION, net.minecraft.world.item.alchemy.Potions.WATER));
        }
    }

    /** Adds up to the stack's count into the 27-slot container; returns how many did not fit. */
    public int giveItem(ItemStack stack) {
        if (stack.isEmpty()) {
            return 0;
        }
        ItemStack remainder = this.companionInventory.addItem(stack);
        return remainder.isEmpty() ? 0 : remainder.getCount();
    }

    /** Pause weapon auto-equip for {@code ticks}; used by /companion disarm so the bag
     * weapon does not jump straight back into the mainhand. */
    public void pauseAutoEquipFor(int ticks) {
        this.autoEquipPausedUntilTick = this.level().getGameTime() + ticks;
    }

    public boolean isAutoEquipPaused() {
        return this.level().getGameTime() < this.autoEquipPausedUntilTick;
    }

    /** Gives an item and, when it is a weapon and the mainhand is empty, equips it at once
     * (used by /companion give and by CompanionWorkGoal's crafted result, which must be
     * allowed to arm the companion even while the auto-equip pause is active). */
    public int giveItemAndEquip(ItemStack stack) {
        // SimpleContainer.addItem mutates the passed stack (shrinks it into the slots), so
        // the weapon test must be taken from a copy before giving. Without the copy the
        // crafted wooden_sword (01:14:55) saw an emptied stack -> isWeapon false -> no equip.
        boolean weapon = isWeapon(stack);
        int leftover = this.giveItem(stack);
        if (weapon && this.getItemBySlot(EquipmentSlot.MAINHAND).isEmpty()) {
            this.equipFirstWeaponFromBag();
        }
        return leftover;
    }

    private void equipFirstWeaponFromBag() {
        for (int i = 0; i < this.companionInventory.getContainerSize(); i++) {
            ItemStack stack = this.companionInventory.getItem(i);
            if (stack.isEmpty() || !isWeapon(stack)) {
                continue;
            }
            this.setItemSlot(EquipmentSlot.MAINHAND, stack.copyWithCount(1));
            if (stack.getCount() <= 1) {
                this.companionInventory.setItem(i, ItemStack.EMPTY);
            } else {
                stack.shrink(1);
            }
            return;
        }
    }

    // ----- owner / order state ---------------------------------------------------------

    public void setOwner(Player player) {
        this.ownerUuid = player.getUUID();
    }

    public Player getOwnerPlayer() {
        return this.ownerUuid == null ? null : this.level().getPlayerByUUID(this.ownerUuid);
    }

    public UUID getOwnerUuid() {
        return this.ownerUuid;
    }

    public boolean isOwner(Player player) {
        return this.ownerUuid != null && this.ownerUuid.equals(player.getUUID());
    }

    public long getCalmUntilTick() {
        return this.calmUntilTick;
    }

    public void setCalmUntilTick(long tick) {
        this.calmUntilTick = tick;
    }

    /** Accessor for diagnostics: the goal selector (protected field on Mob). */
    public net.minecraft.world.entity.ai.goal.GoalSelector getGoalSelectorSafe() {
        return this.goalSelector;
    }

    public HardcoreSelfPreservationGoal survivalGoal() { return this.survivalGoal; }
    public CompanionCombatGoal combatGoal() { return this.combatGoal; }
    public CompanionWorkGoal workGoal() { return this.workGoal; }
    public CompanionOrderGoal orderGoal() { return this.orderGoal; }

    public Order getOrder() {
        return this.order;
    }

    public void setOrder(Order order) {
        this.order = order;
    }

    public BlockPos getGuardAnchor() {
        return this.guardAnchor;
    }

    public void setGuardAnchor(BlockPos guardAnchor) {
        this.guardAnchor = guardAnchor;
    }

    public SimpleContainer getCompanionInventory() {
        return this.companionInventory;
    }

    // ----- survival parity --------------------------------------------------------------

    public double getHunger() { return this.hunger; }
    public double getSaturation() { return this.saturation; }
    public double getHydration() { return this.hydration; }
    public double getBodyTemp() { return this.bodyTemp; }

    public void setHunger(double value) { this.hunger = clamp(value, 0.0, MAX_HUNGER); }
    public void setSaturation(double value) { this.saturation = clamp(value, 0.0, MAX_HUNGER); }
    public void setHydration(double value) { this.hydration = clamp(value, 0.0, MAX_HYDRATION); }
    public void setBodyTemp(double value) { this.bodyTemp = clamp(value, BODY_TEMP_MIN, BODY_TEMP_MAX); }

    public void addHunger(double delta) { this.setHunger(this.hunger + delta); }
    public void addSaturation(double delta) { this.setSaturation(this.saturation + delta); }
    public void addHydration(double delta) { this.setHydration(this.hydration + delta); }
    public void addBodyTemp(double delta) { this.setBodyTemp(this.bodyTemp + delta); }

    private static double clamp(double value, double lo, double hi) {
        return Math.max(lo, Math.min(hi, value));
    }

    /**
     * One metabolic pass per second. Decay is deterministic: idle 0.05/s, moving 0.15/s for
     * hunger and hydration; body temperature moves 0.5/s toward the ambient target (LSO
     * world temperature when LSO is loaded, else the biome base temperature mapped to the
     * LSO scale: 20 + (biomeTemp - 0.8) * 15).
     */
    private void metabolicPass() {
        double dx = this.getX() - this.lastX;
        double dz = this.getZ() - this.lastZ;
        boolean moving = dx * dx + dz * dz > 0.01;
        this.lastX = this.getX();
        this.lastZ = this.getZ();
        if (moving) this.movingLastPass = true;
        double activity = (moving || this.isSprinting()) ? 0.15 : 0.05;
        this.hunger = clamp(this.hunger - activity, 0.0, MAX_HUNGER);
        if (this.hunger <= 0.0 && this.saturation > 0.0) {
            this.saturation = Math.max(0.0, this.saturation - 0.1);
        }
        this.hydration = clamp(this.hydration - activity, 0.0, MAX_HYDRATION);
        if (this.bodyTemp > 30.0) {
            this.hydration = clamp(this.hydration - 0.05, 0.0, MAX_HYDRATION);
        }
        double target = this.ambientBodyTemperature();
        if (this.bodyTemp < target) {
            this.bodyTemp = Math.min(target, this.bodyTemp + 0.5);
        } else if (this.bodyTemp > target) {
            this.bodyTemp = Math.max(target, this.bodyTemp - 0.5);
        }
    }

    /** Ambient target temperature on the LSO scale. */
    private double ambientBodyTemperature() {
        var level = this.level();
        if (level.isClientSide) {
            return this.bodyTemp;
        }
        try {
            Float lso = companionai.compat.LsoBridge.worldTemperature(level, this.blockPosition());
            if (lso != null) {
                return clamp(lso, BODY_TEMP_MIN, BODY_TEMP_MAX);
            }
        } catch (Throwable ignored) {
            // fail-open to biome temperature
        }
        try {
            float biome = level.getBiome(this.blockPosition()).value().getBaseTemperature();
            return clamp(20.0 + (biome - 0.8) * 15.0, BODY_TEMP_MIN, BODY_TEMP_MAX);
        } catch (Throwable ignored) {
            return NORMAL_BODY_TEMP;
        }
    }

    // ----- snapshot cache (owned by SpatialSnapshot) -------------------------------------

    public String getCachedSnapshot() {
        return this.cachedSnapshot;
    }

    public long getCachedSnapshotTick() {
        return this.cachedSnapshotTick;
    }

    public void setCachedSnapshot(String json, long gameTime) {
        this.cachedSnapshot = json;
        this.cachedSnapshotTick = gameTime;
    }

    // ----- automatic equipment ---------------------------------------------------------

    /**
     * Equips the first item in the container that fits an empty equipment slot. Runs at most
     * once per 20 ticks and only fills empty slots (never replaces gear the player handed in).
     */
    private void autoEquipFromInventory() {
        for (int i = 0; i < this.companionInventory.getContainerSize(); i++) {
            ItemStack stack = this.companionInventory.getItem(i);
            if (stack.isEmpty()) {
                continue;
            }
            if (this.isAutoEquipPaused() && isWeapon(stack)) {
                continue;
            }
            EquipmentSlot slot = this.equipmentSlotFor(stack);
            if (slot == null || !this.getItemBySlot(slot).isEmpty()) {
                continue;
            }
            this.setItemSlot(slot, stack.copy());
            this.companionInventory.setItem(i, ItemStack.EMPTY);
            return;
        }
    }

    private EquipmentSlot equipmentSlotFor(ItemStack stack) {
        if (stack.getItem() instanceof ShieldItem) {
            return EquipmentSlot.OFFHAND;
        }
        EquipmentSlot slot = this.getEquipmentSlotForItem(stack);
        if (slot == EquipmentSlot.MAINHAND) {
            return isWeapon(stack) ? EquipmentSlot.MAINHAND : null;
        }
        return slot;
    }

    /**
     * A weapon is any item whose item attribute modifiers add ATTACK_DAMAGE beyond the
     * entity's bare-hand baseline. This is the same computation Mob.doHurtTarget performs
     * (javap: getAttributeValue(ATTACK_DAMAGE) + EnchantmentHelper.modifyDamage on the weapon
     * item), so vanilla swords/axes, tridents/maces and modded weapons (Cataclysm etc.) are
     * recognised by their measured damage, not by a hardcoded class list.
     */
    public static boolean isWeapon(ItemStack stack) {
        if (stack.isEmpty()) {
            return false;
        }
        ItemAttributeModifiers modifiers = stack.get(DataComponents.ATTRIBUTE_MODIFIERS);
        if (modifiers == null) {
            return false;
        }
        double bonus = modifiers.compute(0.0, EquipmentSlot.MAINHAND);
        return bonus > 1.0;
    }

    // ----- persistence -----------------------------------------------------------------

    @Override
    public void addAdditionalSaveData(CompoundTag tag) {
        super.addAdditionalSaveData(tag);
        if (this.ownerUuid != null) {
            tag.putUUID(NBT_OWNER, this.ownerUuid);
        }
        tag.putString(NBT_ORDER, this.order.name());
        tag.putDouble(NBT_HUNGER, this.hunger);
        tag.putDouble(NBT_SATURATION, this.saturation);
        tag.putDouble(NBT_HYDRATION, this.hydration);
        tag.putDouble(NBT_BODY_TEMP, this.bodyTemp);
        if (this.guardAnchor != null) {
            tag.putLong(NBT_GUARD_ANCHOR, this.guardAnchor.asLong());
        }
        HolderLookup.Provider provider = this.registryAccess();
        ListTag items = new ListTag();
        for (int i = 0; i < this.companionInventory.getContainerSize(); i++) {
            ItemStack stack = this.companionInventory.getItem(i);
            if (stack.isEmpty()) {
                continue;
            }
            CompoundTag entry = new CompoundTag();
            entry.putInt("Slot", i);
            entry.put("Item", stack.save(provider));
            items.add(entry);
        }
        tag.put(NBT_INVENTORY, items);
    }

    @Override
    public void readAdditionalSaveData(CompoundTag tag) {
        super.readAdditionalSaveData(tag);
        if (tag.hasUUID(NBT_OWNER)) {
            this.ownerUuid = tag.getUUID(NBT_OWNER);
        }
        if (tag.contains(NBT_HUNGER)) this.hunger = clamp(tag.getDouble(NBT_HUNGER), 0.0, MAX_HUNGER);
        if (tag.contains(NBT_SATURATION)) this.saturation = clamp(tag.getDouble(NBT_SATURATION), 0.0, MAX_HUNGER);
        if (tag.contains(NBT_HYDRATION)) this.hydration = clamp(tag.getDouble(NBT_HYDRATION), 0.0, MAX_HYDRATION);
        if (tag.contains(NBT_BODY_TEMP)) this.bodyTemp = clamp(tag.getDouble(NBT_BODY_TEMP), BODY_TEMP_MIN, BODY_TEMP_MAX);
        if (tag.contains(NBT_ORDER)) {
            try {
                this.order = Order.valueOf(tag.getString(NBT_ORDER));
            } catch (IllegalArgumentException e) {
                this.order = Order.FOLLOW;
            }
        }
        this.guardAnchor = tag.contains(NBT_GUARD_ANCHOR) ? BlockPos.of(tag.getLong(NBT_GUARD_ANCHOR)) : null;
        this.companionInventory.clearContent();
        HolderLookup.Provider provider = this.registryAccess();
        ListTag items = tag.getList(NBT_INVENTORY, Tag.TAG_COMPOUND);
        for (int i = 0; i < items.size(); i++) {
            CompoundTag entry = items.getCompound(i);
            int slot = entry.getInt("Slot");
            if (slot < 0 || slot >= this.companionInventory.getContainerSize()) {
                continue;
            }
            ItemStack stack = ItemStack.parseOptional(provider, entry.getCompound("Item"));
            if (!stack.isEmpty()) {
                this.companionInventory.setItem(slot, stack);
            }
        }
    }
}
