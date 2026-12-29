// server/controllers/brainstormController.js
const { db } = require('../db/database');
const { resolveUpload } = require('../utils/uploadPaths');
const { authorizeTrip } = require('../utils/tripAuth');
const fs = require('fs');
const path = require('path');

/**
 * Reject non-http(s) URLs — a stored `javascript:` URL would execute in every
 * viewer's session when rendered as a link.
 */
const isSafeUrl = (url) => {
    if (url === undefined || url === null || url === '') return true;
    try {
        return ['http:', 'https:'].includes(new URL(url).protocol);
    } catch {
        return false;
    }
};

/**
 * Helper to check if user has edit access to an item's trip
 */
const checkItemEditAccess = (itemId, userId) => {
    const item = db.prepare('SELECT trip_id FROM brainstorm_items WHERE id = ?').get(itemId);
    if (!item) return { allowed: false, error: 'Item not found', status: 404 };

    const tripMember = db.prepare(`
    SELECT role FROM trip_members 
    WHERE trip_id = ? AND user_id = ?
  `).get(item.trip_id, userId);

    if (!tripMember || !['owner', 'editor'].includes(tripMember.role)) {
        return { allowed: false, error: 'Access denied', status: 403 };
    }

    return { allowed: true, tripId: item.trip_id };
};

/**
 * Resolve an incoming group_id for an item in tripId.
 * undefined = field not provided (keep current), null = ungroup,
 * a number = validated group id, false = invalid (caller responds 400).
 * The trip check matters: accepting a foreign group id would let an editor
 * of trip A attach items to trip B's groups (same IDOR class as the
 * resource-id routes).
 */
const resolveGroupId = (rawGroupId, tripId) => {
    if (rawGroupId === undefined) return undefined;
    if (rawGroupId === null || rawGroupId === '') return null;
    const gid = parseInt(rawGroupId, 10);
    if (Number.isNaN(gid)) return false;
    const group = db.prepare('SELECT trip_id FROM brainstorm_groups WHERE id = ?').get(gid);
    if (!group || group.trip_id !== tripId) return false;
    return gid;
};

/**
 * Get all brainstorm items for a trip
 */
const getBrainstormItems = async (req, res) => {
    try {
        const { tripId } = req.params;

        const items = db.prepare(`
      SELECT bi.*, u.name as creator_name, u.profile_image as creator_image,
        (SELECT status FROM brainstorm_item_user_status s
          WHERE s.item_id = bi.id AND s.user_id = ?) as my_status
      FROM brainstorm_items bi
      LEFT JOIN users u ON bi.created_by = u.id
      WHERE bi.trip_id = ?
      ORDER BY bi.created_at DESC
    `).all(req.user.id, tripId);

        res.json({ items });
    } catch (error) {
        console.error('Error fetching brainstorm items:', error);
        res.status(500).json({ message: 'Failed to fetch brainstorm items' });
    }
};

/**
 * Get a single brainstorm item
 */
const getBrainstormItem = async (req, res) => {
    try {
        const { itemId } = req.params;

        const item = db.prepare(`
      SELECT bi.*, u.name as creator_name, u.profile_image as creator_image
      FROM brainstorm_items bi
      LEFT JOIN users u ON bi.created_by = u.id
      WHERE bi.id = ?
    `).get(itemId);

        if (!item) {
            return res.status(404).json({ message: 'Brainstorm item not found' });
        }

        // The route is keyed by the item id alone, so membership has to be
        // checked against the trip that owns the item (ids are sequential —
        // without this any account could read any trip's ideas).
        if (!authorizeTrip(res, item.trip_id, req.user.id, 'view')) return;

        res.json({ item });
    } catch (error) {
        console.error('Error fetching brainstorm item:', error);
        res.status(500).json({ message: 'Failed to fetch brainstorm item' });
    }
};

/**
 * Create a new brainstorm item
 */
const createBrainstormItem = async (req, res) => {
    try {
        const { tripId } = req.params;
        const userId = req.user.id;
        const {
            type,
            title,
            content,
            url,
            latitude,
            longitude,
            location_name,
            position_x,
            position_y,
            color,
            priority
        } = req.body;

        if (!isSafeUrl(url)) {
            return res.status(400).json({ message: 'Only http(s) links are allowed' });
        }

        const groupId = resolveGroupId(req.body.group_id, tripId);
        if (groupId === false) {
            return res.status(400).json({ message: 'Invalid group for this trip' });
        }

        // Validate type
        const validTypes = ['place', 'note', 'image', 'link', 'idea'];
        if (!validTypes.includes(type)) {
            return res.status(400).json({ message: 'Invalid item type' });
        }

        // Handle image upload if present
        let imagePath = null;
        if (req.file) {
            imagePath = `/uploads/${req.file.filename}`;
        }

        const result = db.prepare(`
      INSERT INTO brainstorm_items (
        trip_id, type, title, content, url, image_path,
        latitude, longitude, location_name,
        position_x, position_y, color, priority, group_id, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
            tripId,
            type,
            title || null,
            content || null,
            url || null,
            imagePath,
            latitude || null,
            longitude || null,
            location_name || null,
            position_x || 100,
            position_y || 100,
            color || null,
            priority || 0,
            groupId ?? null,
            userId
        );

        const newItem = db.prepare(`
      SELECT bi.*, u.name as creator_name, u.profile_image as creator_image
      FROM brainstorm_items bi
      LEFT JOIN users u ON bi.created_by = u.id
      WHERE bi.id = ?
    `).get(result.lastInsertRowid);

        res.status(201).json({ item: newItem });
    } catch (error) {
        console.error('Error creating brainstorm item:', error);
        res.status(500).json({ message: 'Failed to create brainstorm item' });
    }
};

/**
 * Update a brainstorm item
 */
const updateBrainstormItem = async (req, res) => {
    try {
        const { itemId } = req.params;

        // Check edit access
        const access = checkItemEditAccess(itemId, req.user.id);
        if (!access.allowed) {
            return res.status(access.status).json({ message: access.error });
        }

        const {
            title,
            content,
            url,
            latitude,
            longitude,
            location_name,
            position_x,
            position_y,
            color,
            priority,
            remove_image
        } = req.body;

        if (!isSafeUrl(url)) {
            return res.status(400).json({ message: 'Only http(s) links are allowed' });
        }

        // Get existing item
        const existingItem = db.prepare('SELECT * FROM brainstorm_items WHERE id = ?').get(itemId);
        if (!existingItem) {
            return res.status(404).json({ message: 'Brainstorm item not found' });
        }

        // Membership: undefined keeps the current group, null/'' ungroups,
        // a number is validated against this item's trip
        const resolvedGroupId = resolveGroupId(req.body.group_id, existingItem.trip_id);
        if (resolvedGroupId === false) {
            return res.status(400).json({ message: 'Invalid group for this trip' });
        }
        const finalGroupId = resolvedGroupId === undefined ? existingItem.group_id : resolvedGroupId;

        // Handle image
        let imagePath = existingItem.image_path;
        if (remove_image === 'true' && existingItem.image_path) {
            // Delete old image file
            const oldPath = resolveUpload(existingItem.image_path);
            if (fs.existsSync(oldPath)) {
                fs.unlinkSync(oldPath);
            }
            imagePath = null;
        }
        if (req.file) {
            // Delete old image if exists
            if (existingItem.image_path) {
                const oldPath = resolveUpload(existingItem.image_path);
                if (fs.existsSync(oldPath)) {
                    fs.unlinkSync(oldPath);
                }
            }
            imagePath = `/uploads/${req.file.filename}`;
        }

        // Text fields: absent keeps the stored value, an empty string CLEARS
        // it. (They used to go through COALESCE, so a field could be changed
        // but never emptied — the old text came back after every save.)
        const textField = (incoming, current) => {
            if (incoming === undefined || incoming === null) return current;
            return String(incoming).trim() === '' ? null : incoming;
        };
        // Coordinates: absent or empty keeps them; clear_location drops the
        // place altogether (name and pin)
        const clearLocation = req.body.clear_location === 'true' || req.body.clear_location === true;
        const coordinate = (incoming, current) => {
            if (clearLocation) return null;
            if (incoming === undefined || incoming === null || incoming === '') return current;
            const n = Number(incoming);
            return Number.isFinite(n) ? n : current;
        };

        db.prepare(`
      UPDATE brainstorm_items SET
        title = ?,
        content = ?,
        url = ?,
        image_path = ?,
        latitude = ?,
        longitude = ?,
        location_name = ?,
        position_x = COALESCE(?, position_x),
        position_y = COALESCE(?, position_y),
        color = COALESCE(?, color),
        priority = COALESCE(?, priority),
        group_id = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
            textField(title, existingItem.title),
            textField(content, existingItem.content),
            textField(url, existingItem.url),
            imagePath,
            coordinate(latitude, existingItem.latitude),
            coordinate(longitude, existingItem.longitude),
            clearLocation ? null : textField(location_name, existingItem.location_name),
            position_x,
            position_y,
            color,
            priority,
            finalGroupId,
            itemId
        );

        const updatedItem = db.prepare(`
      SELECT bi.*, u.name as creator_name, u.profile_image as creator_image
      FROM brainstorm_items bi
      LEFT JOIN users u ON bi.created_by = u.id
      WHERE bi.id = ?
    `).get(itemId);

        res.json({ item: updatedItem });
    } catch (error) {
        console.error('Error updating brainstorm item:', error);
        res.status(500).json({ message: 'Failed to update brainstorm item' });
    }
};

/**
 * Update item position (for drag and drop on canvas)
 */
const updateItemPosition = async (req, res) => {
    try {
        const { itemId } = req.params;
        const { position_x, position_y } = req.body;

        // Check edit access
        const access = checkItemEditAccess(itemId, req.user.id);
        if (!access.allowed) {
            return res.status(access.status).json({ message: access.error });
        }

        db.prepare(`
      UPDATE brainstorm_items SET
        position_x = ?,
        position_y = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(position_x, position_y, itemId);

        res.json({ success: true });
    } catch (error) {
        console.error('Error updating item position:', error);
        res.status(500).json({ message: 'Failed to update item position' });
    }
};

/**
 * Batch update positions (for multiple items moved)
 */
const MAX_BATCH_POSITIONS = 500;

const batchUpdatePositions = async (req, res) => {
    try {
        const { positions } = req.body; // Array of { id, position_x, position_y }

        if (!Array.isArray(positions)) {
            return res.status(400).json({ message: 'positions must be an array' });
        }
        if (positions.length > MAX_BATCH_POSITIONS) {
            return res.status(400).json({ message: `Too many positions (max ${MAX_BATCH_POSITIONS})` });
        }

        // Every item must belong to a trip the caller can edit — this endpoint
        // takes bare item ids, so authorization has to be per item.
        for (const item of positions) {
            const access = checkItemEditAccess(item.id, req.user.id);
            if (!access.allowed) {
                return res.status(access.status).json({ message: access.error });
            }
        }

        const updateStmt = db.prepare(`
      UPDATE brainstorm_items SET
        position_x = ?,
        position_y = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);

        const updateMany = db.transaction((items) => {
            for (const item of items) {
                updateStmt.run(item.position_x, item.position_y, item.id);
            }
        });

        updateMany(positions);

        res.json({ success: true });
    } catch (error) {
        console.error('Error batch updating positions:', error);
        res.status(500).json({ message: 'Failed to update positions' });
    }
};

/**
 * Delete a brainstorm item
 */
const deleteBrainstormItem = async (req, res) => {
    try {
        const { itemId } = req.params;

        // Check edit access
        const access = checkItemEditAccess(itemId, req.user.id);
        if (!access.allowed) {
            return res.status(access.status).json({ message: access.error });
        }

        // Get item to delete image if exists
        const item = db.prepare('SELECT * FROM brainstorm_items WHERE id = ?').get(itemId);
        if (!item) {
            return res.status(404).json({ message: 'Brainstorm item not found' });
        }

        // Delete image file if exists
        if (item.image_path) {
            const imagePath = resolveUpload(item.image_path);
            if (fs.existsSync(imagePath)) {
                fs.unlinkSync(imagePath);
            }
        }

        db.prepare('DELETE FROM brainstorm_items WHERE id = ?').run(itemId);

        res.json({ message: 'Brainstorm item deleted successfully' });
    } catch (error) {
        console.error('Error deleting brainstorm item:', error);
        res.status(500).json({ message: 'Failed to delete brainstorm item' });
    }
};

/**
 * Get brainstorm items for public view (by trip public token)
 */
const getPublicBrainstormItems = async (req, res) => {
    try {
        const { token } = req.params;

        // Find trip by public share token
        const trip = db.prepare('SELECT id, is_brainstorm_public FROM trips WHERE public_share_token = ?').get(token);
        if (!trip) {
            return res.status(404).json({ message: 'Trip not found or not shared publicly' });
        }

        // Brainstorming is only exposed publicly when the owner opted in
        if (!trip.is_brainstorm_public) {
            return res.status(403).json({ message: 'Brainstorming is not shared publicly for this trip' });
        }

        const items = db.prepare(`
      SELECT bi.*, u.name as creator_name, u.profile_image as creator_image
      FROM brainstorm_items bi
      LEFT JOIN users u ON bi.created_by = u.id
      WHERE bi.trip_id = ?
      ORDER BY bi.created_at DESC
    `).all(trip.id);

        // Group rectangles are part of the board layout the owner chose to share
        const groups = db.prepare(`
      SELECT * FROM brainstorm_groups WHERE trip_id = ?
    `).all(trip.id);

        res.json({ items, groups });
    } catch (error) {
        console.error('Error fetching public brainstorm items:', error);
        res.status(500).json({ message: 'Failed to fetch brainstorm items' });
    }
};

/**
 * Get all brainstorm groups for a trip
 */
const getBrainstormGroups = async (req, res) => {
    try {
        const { tripId } = req.params;

        const groups = db.prepare(`
      SELECT bg.*
      FROM brainstorm_groups bg
      WHERE bg.trip_id = ?
      ORDER BY bg.created_at ASC
    `).all(tripId);

        res.json({ groups });
    } catch (error) {
        console.error('Error fetching brainstorm groups:', error);
        res.status(500).json({ message: 'Failed to fetch brainstorm groups' });
    }
};

/**
 * Create a new brainstorm group
 */
const createBrainstormGroup = async (req, res) => {
    try {
        const { tripId } = req.params;
        const userId = req.user.id;
        const {
            title,
            color,
            position_x,
            position_y,
            width,
            height
        } = req.body;

        const result = db.prepare(`
      INSERT INTO brainstorm_groups (
        trip_id, title, color, position_x, position_y, width, height, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
            tripId,
            title || 'New Group',
            color || '#e5e7eb',
            position_x || 100,
            position_y || 100,
            width || 300,
            height || 300,
            userId
        );

        const newGroup = db.prepare(`
      SELECT * FROM brainstorm_groups WHERE id = ?
    `).get(result.lastInsertRowid);

        res.status(201).json({ group: newGroup });
    } catch (error) {
        console.error('Error creating brainstorm group:', error);
        res.status(500).json({ message: 'Failed to create brainstorm group' });
    }
};

/**
 * Update a brainstorm group
 */
const updateBrainstormGroup = async (req, res) => {
    try {
        const { groupId } = req.params;
        const userId = req.user.id;

        // Verify group exists
        const group = db.prepare('SELECT * FROM brainstorm_groups WHERE id = ?').get(groupId);
        if (!group) {
            return res.status(404).json({ message: 'Group not found' });
        }

        // Check edit access against the group's own trip
        // (checkItemEditAccess resolves brainstorm_items, so it can't be reused here)
        const tripMember = db.prepare(`
            SELECT role FROM trip_members 
            WHERE trip_id = ? AND user_id = ?
        `).get(group.trip_id, userId);

        if (!tripMember || !['owner', 'editor'].includes(tripMember.role)) {
            return res.status(403).json({ message: 'Access denied' });
        }


        const {
            title,
            color,
            position_x,
            position_y,
            width,
            height
        } = req.body;

        db.prepare(`
      UPDATE brainstorm_groups SET
        title = COALESCE(?, title),
        color = COALESCE(?, color),
        position_x = COALESCE(?, position_x),
        position_y = COALESCE(?, position_y),
        width = COALESCE(?, width),
        height = COALESCE(?, height),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
            title,
            color,
            position_x,
            position_y,
            width,
            height,
            groupId
        );

        const updatedGroup = db.prepare(`
      SELECT * FROM brainstorm_groups WHERE id = ?
    `).get(groupId);

        res.json({ group: updatedGroup });
    } catch (error) {
        console.error('Error updating brainstorm group:', error);
        res.status(500).json({ message: 'Failed to update brainstorm group' });
    }
};

/**
 * Delete a brainstorm group
 */
const deleteBrainstormGroup = async (req, res) => {
    try {
        const { groupId } = req.params;
        const userId = req.user.id;

        const group = db.prepare('SELECT * FROM brainstorm_groups WHERE id = ?').get(groupId);
        if (!group) {
            return res.status(404).json({ message: 'Group not found' });
        }

        // Check edit access
        const tripMember = db.prepare(`
            SELECT role FROM trip_members 
            WHERE trip_id = ? AND user_id = ?
        `).get(group.trip_id, userId);

        if (!tripMember || !['owner', 'editor'].includes(tripMember.role)) {
            return res.status(403).json({ message: 'Access denied' });
        }

        db.prepare('DELETE FROM brainstorm_groups WHERE id = ?').run(groupId);

        res.json({ message: 'Group deleted successfully' });
    } catch (error) {
        console.error('Error deleting brainstorm group:', error);
        res.status(500).json({ message: 'Failed to delete brainstorm group' });
    }
};

/**
 * Field status for an idea (done / dismissed), in one of two scopes:
 *   scope 'me'    -> a personal row, invisible to the rest of the group
 *   scope 'group' -> stamped on the item itself, visible to everyone
 * status null clears the chosen scope. Any trip member may use either
 * scope — same trust-of-the-party rule as settlement payments.
 */
const setItemStatus = (req, res) => {
    try {
        const { itemId } = req.params;
        const { status, scope } = req.body;
        const userId = req.user.id;

        if (status !== null && !['done', 'dismissed'].includes(status)) {
            return res.status(400).json({ message: 'status must be done, dismissed or null' });
        }
        if (!['me', 'group'].includes(scope)) {
            return res.status(400).json({ message: 'scope must be me or group' });
        }

        const item = db.prepare('SELECT * FROM brainstorm_items WHERE id = ?').get(itemId);
        if (!item) {
            return res.status(404).json({ message: 'Brainstorm item not found' });
        }
        const member = db.prepare(
            'SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?'
        ).get(item.trip_id, userId);
        if (!member) {
            return res.status(403).json({ message: 'Access denied' });
        }

        if (scope === 'me') {
            if (status === null) {
                db.prepare('DELETE FROM brainstorm_item_user_status WHERE item_id = ? AND user_id = ?')
                    .run(itemId, userId);
            } else {
                db.prepare(`
          INSERT INTO brainstorm_item_user_status (item_id, user_id, status) VALUES (?, ?, ?)
          ON CONFLICT(item_id, user_id) DO UPDATE SET status = excluded.status, created_at = CURRENT_TIMESTAMP
        `).run(itemId, userId, status);
            }
        } else {
            const now = new Date().toISOString();
            db.prepare(`
        UPDATE brainstorm_items SET
          done_at = ?, done_by = ?,
          dismissed_at = ?, dismissed_by = ?
        WHERE id = ?
      `).run(
                status === 'done' ? now : null,
                status === 'done' ? userId : null,
                status === 'dismissed' ? now : null,
                status === 'dismissed' ? userId : null,
                itemId
            );
        }

        const updated = db.prepare(`
      SELECT bi.*, u.name as creator_name, u.profile_image as creator_image,
        (SELECT s.status FROM brainstorm_item_user_status s
          WHERE s.item_id = bi.id AND s.user_id = ?) as my_status
      FROM brainstorm_items bi
      LEFT JOIN users u ON bi.created_by = u.id
      WHERE bi.id = ?
    `).get(userId, itemId);

        res.json({ item: updated, scope });
    } catch (error) {
        console.error('Error setting item status:', error);
        res.status(500).json({ message: 'Failed to update status' });
    }
};

module.exports = {
    setItemStatus,
    getBrainstormItems,
    getBrainstormItem,
    createBrainstormItem,
    updateBrainstormItem,
    updateItemPosition,
    batchUpdatePositions,
    deleteBrainstormItem,
    getPublicBrainstormItems,
    getBrainstormGroups,
    createBrainstormGroup,
    updateBrainstormGroup,
    deleteBrainstormGroup
};
