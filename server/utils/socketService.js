// server/utils/socketService.js
// Real-time collaboration service using Socket.IO

const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { db } = require('../db/database');

let io = null;

// Track users in each trip room
const tripRooms = new Map(); // tripId -> Map of { odId, userName, userId }

/**
 * Initialize Socket.IO with the HTTP server
 */
function initializeSocket(httpServer) {
    io = new Server(httpServer, {
        cors: {
            origin: process.env.CORS_ORIGINS
                ? process.env.CORS_ORIGINS.split(',').map(o => o.trim())
                : ['http://localhost:3000', 'capacitor://localhost', 'https://localhost'],
            methods: ['GET', 'POST'],
            credentials: true
        },
        pingTimeout: 60000,
        pingInterval: 25000
    });

    // Authentication middleware
    io.use(async (socket, next) => {
        const token = socket.handshake.auth?.token;
        const publicToken = socket.handshake.auth?.publicToken;

        if (token) {
            try {
                const decoded = jwt.verify(token, process.env.JWT_SECRET);
                socket.userId = decoded.userId; // JWT stores userId, not id

                // Look up user name and avatar from database
                const user = db.prepare('SELECT name, profile_image, password_changed_at FROM users WHERE id = ?').get(decoded.userId);

                // Same revocation rule as the HTTP auth middleware: tokens
                // issued before the last password change are rejected
                if (user?.password_changed_at && decoded.iat < user.password_changed_at) {
                    return next(new Error('Invalid token'));
                }

                socket.userName = user?.name || 'Anonymous';
                socket.profileImage = user?.profile_image || null;

                next();
            } catch (err) {
                console.error('[Socket] Auth error:', err.message);
                next(new Error('Invalid token'));
            }
        } else if (publicToken) {
            try {
                // Validate public token
                const trip = db.prepare('SELECT id, is_brainstorm_public FROM trips WHERE public_share_token = ?').get(publicToken);

                if (trip) {
                    socket.userId = `public-${socket.id.substring(0, 5)}`; // Temp ID
                    socket.userName = 'Guest'; // Or 'Public Viewer'
                    socket.isPublic = true;
                    socket.publicTripId = trip.id;
                    // Public users are only allowed to see brainstorming if enabled
                    socket.publicBrainstormAllowed = !!trip.is_brainstorm_public;

                    next();
                } else {
                    next(new Error('Invalid public token'));
                }
            } catch (err) {
                console.error('[Socket] Public auth error:', err.message);
                next(new Error('Invalid public token'));
            }
        } else {
            next(new Error('Authentication required'));
        }
    });

    /**
     * Guard for client-relayed events.
     *
     * Only the brainstorm board relays through the client (its REST handlers
     * do not broadcast); every other trip event is emitted by the server from
     * the controller that performed the write, so there is nothing to forge.
     *
     * A relay is accepted only from a socket that
     *  - is a signed-in member (public share guests are read-only),
     *  - actually joined that trip's room, and
     *  - holds an editing role on the trip RIGHT NOW. The role is read from
     *    the database on every relay rather than remembered from join time,
     *    so a viewer cannot push fake edits into other members' boards and a
     *    removed or downgraded member loses the ability immediately.
     */
    const relayRoleStmt = db.prepare(
        'SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?'
    );
    const canRelay = (socket, data) => {
        if (!data || typeof data.tripId !== 'string') return false;
        if (socket.isPublic) return false;
        if (!socket.rooms.has(`trip:${data.tripId}`)) return false;
        const member = relayRoleStmt.get(data.tripId, socket.userId);
        return !!member && (member.role === 'owner' || member.role === 'editor');
    };

    /**
     * Relay a client event into a trip's rooms.
     *
     * Trip members share `trip:<id>`. Public share guests sit in a separate
     * `trip:<id>:public` room that only ever receives brainstorm events —
     * the trip room's payloads (transportation, checklists, budgets, presence)
     * contain fields the public REST endpoint deliberately strips (e.g.
     * `confirmation_code`), so guests must never share a room with members.
     */
    const relayToTrip = (socket, tripId, event, payload, { includePublic = false } = {}) => {
        socket.to(`trip:${tripId}`).emit(event, payload);
        if (includePublic) {
            socket.to(`trip:${tripId}:public`).emit(event, payload);
        }
    };

    // Connection handler
    io.on('connection', (socket) => {
        // Join a trip room
        socket.on('trip:join', async (tripId) => {
            try {
                if (socket.isPublic) {
                    // Public guests join a separate room that only receives
                    // brainstorm events, and only when brainstorming is
                    // actually shared publicly. They are not tracked as room
                    // members and receive no presence information.
                    if (socket.publicTripId !== tripId || !socket.publicBrainstormAllowed) {
                        socket.emit('error', { message: 'Access denied to this trip' });
                        return;
                    }
                    socket.join(`trip:${tripId}:public`);
                    socket.emit('room:members', []);
                    return;
                }

                // Authenticated user: check DB
                const member = db.prepare(`
                  SELECT role FROM trip_members
                  WHERE trip_id = ? AND user_id = ?
                `).get(tripId, socket.userId);

                if (!member) {
                    socket.emit('error', { message: 'Access denied to this trip' });
                    return;
                }

                const roomName = `trip:${tripId}`;

                // Check if user is already in this room (prevent duplicate notifications)
                const currentMembers = getTripRoomMembers(tripId);
                const alreadyInRoom = currentMembers.some(m => m.userId === socket.userId);

                // Leave any OTHER trip rooms (not the current one if rejoining)
                socket.rooms.forEach(room => {
                    if (room.startsWith('trip:') && room !== roomName) {
                        socket.leave(room);
                        // Still there through another tab or device?
                        if (userHasOtherSocketInRoom(room, socket)) return;
                        removeFromTripRoom(room.slice('trip:'.length), socket.userId);
                        socket.to(room).emit('user:left', {
                            userId: socket.userId,
                            userName: socket.userName
                        });
                    }
                });

                // If not already in room, join and broadcast
                if (!alreadyInRoom) {
                    // Join the room
                    socket.join(roomName);

                    // Track user in room
                    addToTripRoom(tripId, {
                        socketId: socket.id,
                        userId: socket.userId,
                        userName: socket.userName,
                        profileImage: socket.profileImage,
                        role: member.role
                    });

                    // Notify others in the room
                    socket.to(roomName).emit('user:joined', {
                        userId: socket.userId,
                        userName: socket.userName,
                        profileImage: socket.profileImage,
                        role: member.role
                    });

                } else {
                    // Just join the room (for this socket) without broadcasting
                    socket.join(roomName);
                    // Update the socket ID for existing user
                    addToTripRoom(tripId, {
                        socketId: socket.id,
                        userId: socket.userId,
                        userName: socket.userName,
                        profileImage: socket.profileImage,
                        role: member.role
                    });
                }

                // Send current room members to the joining user
                const roomMembers = getTripRoomMembers(tripId);
                socket.emit('room:members', roomMembers);
            } catch (error) {
                console.error('[Socket] Error joining trip:', error);
                socket.emit('error', { message: 'Failed to join trip room' });
            }
        });

        // Leave a trip room
        socket.on('trip:leave', (tripId) => {
            if (socket.isPublic) {
                socket.leave(`trip:${tripId}:public`);
                return;
            }
            const roomName = `trip:${tripId}`;
            if (!socket.rooms.has(roomName)) return;
            socket.leave(roomName);
            if (userHasOtherSocketInRoom(roomName, socket)) return;
            removeFromTripRoom(tripId, socket.userId);

            socket.to(roomName).emit('user:left', {
                userId: socket.userId,
                userName: socket.userName
            });
        });

        // Brainstorm events
        socket.on('brainstorm:create', (data) => {
            if (!canRelay(socket, data)) return;
            relayToTrip(socket, data.tripId, 'brainstorm:created', data.item, { includePublic: true });
        });

        socket.on('brainstorm:update', (data) => {
            if (!canRelay(socket, data)) return;
            relayToTrip(socket, data.tripId, 'brainstorm:updated', data.item, { includePublic: true });
        });

        socket.on('brainstorm:delete', (data) => {
            if (!canRelay(socket, data)) return;
            relayToTrip(socket, data.tripId, 'brainstorm:deleted', data.itemId, { includePublic: true });
        });

        socket.on('brainstorm:move', (data) => {
            if (!canRelay(socket, data)) return;
            relayToTrip(socket, data.tripId, 'brainstorm:moved', {
                itemId: data.itemId,
                position_x: data.position_x,
                position_y: data.position_y
            }, { includePublic: true });
        });

        // Batched item moves (group drags, multi-select drags) — one event
        // instead of N per-item relays
        socket.on('brainstorm:batchMove', (data) => {
            if (!canRelay(socket, data)) return;
            relayToTrip(socket, data.tripId, 'brainstorm:batchMoved', {
                positions: data.positions,
                group: data.group || null
            }, { includePublic: true });
        });

        // Brainstorm group events
        socket.on('brainstormGroup:create', (data) => {
            if (!canRelay(socket, data)) return;
            relayToTrip(socket, data.tripId, 'brainstormGroup:created', data.group, { includePublic: true });
        });

        socket.on('brainstormGroup:update', (data) => {
            if (!canRelay(socket, data)) return;
            relayToTrip(socket, data.tripId, 'brainstormGroup:updated', data.group, { includePublic: true });
        });

        socket.on('brainstormGroup:delete', (data) => {
            if (!canRelay(socket, data)) return;
            relayToTrip(socket, data.tripId, 'brainstormGroup:deleted', data.groupId, { includePublic: true });
        });

        // NOTE: there are deliberately no relay handlers for activities,
        // lodging, transport, budgets, expenses, checklists or members.
        // Those events are emitted by the server itself (emitToTrip in the
        // controllers) after the write succeeded.

        // Presence cleanup. This must hang off `disconnecting`: by the time
        // `disconnect` fires socket.io has already emptied socket.rooms, so
        // the loop below would never run and everyone who closed a tab would
        // stay listed as online.
        socket.on('disconnecting', () => {
            if (socket.isPublic) return; // guests are untracked, no presence to clean up
            socket.rooms.forEach(room => {
                if (!room.startsWith('trip:') || room.endsWith(':public')) return;
                const tripId = room.slice('trip:'.length);
                // Same user still present through another tab or device?
                if (userHasOtherSocketInRoom(room, socket)) return;

                removeFromTripRoom(tripId, socket.userId);
                socket.to(room).emit('user:left', {
                    userId: socket.userId,
                    userName: socket.userName
                });
            });
        });
    });

    console.log('[Socket] Socket.IO initialized');
    return io;
}

// Helper functions for room tracking

/** Whether another live socket of the same user is in the room. */
function userHasOtherSocketInRoom(roomName, socket) {
    const room = io?.sockets.adapter.rooms.get(roomName);
    if (!room) return false;
    for (const socketId of room) {
        if (socketId === socket.id) continue;
        const other = io.sockets.sockets.get(socketId);
        if (other && other.userId === socket.userId) return true;
    }
    return false;
}

function addToTripRoom(tripId, user) {
    if (!tripRooms.has(tripId)) {
        tripRooms.set(tripId, new Map());
    }
    tripRooms.get(tripId).set(user.userId, user);
}

function removeFromTripRoom(tripId, userId) {
    if (tripRooms.has(tripId)) {
        tripRooms.get(tripId).delete(userId);
        if (tripRooms.get(tripId).size === 0) {
            tripRooms.delete(tripId);
        }
    }
}

function getTripRoomMembers(tripId) {
    if (!tripRooms.has(tripId)) return [];
    return Array.from(tripRooms.get(tripId).values());
}

/**
 * Get the Socket.IO instance
 */
function getIO() {
    if (!io) {
        throw new Error('Socket.IO not initialized');
    }
    return io;
}

/**
 * Emit an event to all users in a trip room, optionally excluding a specific user
 * @param {string} tripId - The trip ID
 * @param {string} event - The event name
 * @param {*} data - The data to emit
 * @param {string} excludeUserId - Optional user ID to exclude from receiving the event
 */
function emitToTrip(tripId, event, data, excludeUserId = null) {
    if (io) {
        const roomName = `trip:${tripId}`;
        const room = io.sockets.adapter.rooms.get(roomName);

        if (!room) return;

        // Emit to each socket in the room, excluding the specified user
        for (const socketId of room) {
            const socket = io.sockets.sockets.get(socketId);
            if (socket && socket.userId !== excludeUserId) {
                socket.emit(event, data);
            }
        }
    }
}

/**
 * Take a user out of a trip's live room — called when their membership is
 * revoked. Without this they would keep receiving every event of the trip
 * (confirmation codes, expenses, ...) until they happened to disconnect.
 */
function removeUserFromTrip(tripId, userId) {
    if (!io) return;
    const uid = Number(userId);
    const roomName = `trip:${tripId}`;
    const room = io.sockets.adapter.rooms.get(roomName);
    if (room) {
        for (const socketId of [...room]) {
            const socket = io.sockets.sockets.get(socketId);
            if (socket && socket.userId === uid) {
                socket.leave(roomName);
                socket.emit('trip:access-revoked', { tripId });
            }
        }
    }
    if (tripRooms.get(tripId)?.has(uid)) {
        const { userName } = tripRooms.get(tripId).get(uid);
        removeFromTripRoom(tripId, uid);
        io.to(roomName).emit('user:left', { userId: uid, userName });
    }
}

/** Close every live connection of a user (account deleted). */
function disconnectUser(userId) {
    if (!io) return;
    const uid = Number(userId);
    for (const socket of io.sockets.sockets.values()) {
        if (socket.userId === uid) socket.disconnect(true);
    }
}

module.exports = {
    initializeSocket,
    getIO,
    emitToTrip,
    removeUserFromTrip,
    disconnectUser
};
