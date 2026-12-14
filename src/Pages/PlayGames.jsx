import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { toast } from 'react-toastify';
import { LuSwords } from 'react-icons/lu';

import { supabase } from '../lib/supabase';
import { useSession } from '../lib/useSession';
import { EmptyState } from '../Components/ui';
import CreateBattleCard from '../Components/play/CreateBattleCard';
import { BattleRow, LiveRow } from '../Components/play/BattleRows';
import JoinBattleSheet from '../Components/play/JoinBattleSheet';
import QuickMatchSheet from '../Components/play/QuickMatchSheet';
import MatchRoom from '../Components/play/MatchRoom';
import { RULES } from '../config/site';

const STAKE_FILTERS = [
    { key: 'all', label: 'All', test: () => true },
    { key: 'low', label: '₹50–100', test: (f) => f <= 100 },
    { key: 'mid', label: '₹101–500', test: (f) => f > 100 && f <= 500 },
    { key: 'high', label: '₹500+', test: (f) => f > 500 },
];
const LAST_STAKE_KEY = 'wg-last-stake';

const PlayGames = () => {
    // User and wallet state
    const [user, setUser] = useState(null);
    const [username, setUsername] = useState('');
    const { balance: walletBalance, refreshWallet } = useSession();
    const refreshWalletRef = useRef(refreshWallet);
    refreshWalletRef.current = refreshWallet;
    const [searchParams, setSearchParams] = useSearchParams();

    // Connection status (shown as a badge instead of toasts)
    const [connState, setConnState] = useState('connecting'); // connecting | connected | reconnecting | offline

    // Quick match (centre Play tab) — uses the server's matchmaking queue
    const [quickOpen, setQuickOpen] = useState(searchParams.get('quick') === '1');
    const [quickStake, setQuickStake] = useState(() => Number(localStorage.getItem(LAST_STAKE_KEY)) || 100);
    const [queueing, setQueueing] = useState(false);
    const quickStakeRef = useRef(quickStake);
    quickStakeRef.current = quickStake;

    // Lobby UI
    const [stakeFilter, setStakeFilter] = useState('all');
    const [joinTarget, setJoinTarget] = useState(null);
    
    // Game room state
    const [gameRoom, setGameRoom] = useState(() => {
    const stored = localStorage.getItem('matchedGameRoom');
    return stored ? JSON.parse(stored) : null;
});
    const [isReady, setIsReady] = useState(false);
    const [opponentReady, setOpponentReady] = useState(false);
    const [roomCode, setRoomCode] = useState('');
    const [showRoomInput, setShowRoomInput] = useState(false);
    const [matchStatus, setMatchStatus] = useState('');
    const [isReconnecting, setIsReconnecting] = useState(false);
    const [opponentDisconnectedInfo, setOpponentDisconnectedInfo] = useState(null);
    const hasNavigatedRef = useRef(false);
    
    // Battle creation state
    const [battleAmount, setBattleAmount] = useState('');
    const [battleComment, setBattleComment] = useState('');
    const [openBattles, setOpenBattles] = useState([]);
    const [realBattles, setRealBattles] = useState([]);
    // Listen for real running battles
    // Handler for running battles update
    function handleRunningBattlesUpdate(data) {
        const now = Date.now();
        const battlesWithTimestamp = (data.runningBattles || []).map(battle => ({
            ...battle,
            receivedAt: now
        }));
        setRealBattles(battlesWithTimestamp);
    }
    // The server cancelled the match (opponent cancelled, timeout, or someone couldn't pay)
    const handleMatchCancelled = (data) => {
        const active = gameRoomRef.current;
        if (active?.battleId && data?.battleId && data.battleId !== active.battleId) return;
        localStorage.removeItem('matchedGameRoom');
        setGameRoom(null);
        setShowRoomInput(false);
        setRoomCode('');
        setIsReady(false);
        setOpponentReady(false);
        setOpponentDisconnectedInfo(null);
        // Clear the earlier match toasts so this outcome shows immediately (the container shows only 3).
        toast.dismiss();
        if (data?.reason === 'PAYMENT_FAILED') toast.error(data.message);
        else toast.info(data?.message || 'The match was cancelled.');
    };


    // Timer state for auto-cancel
    const [roomCodeTimer, setRoomCodeTimer] = useState(180);
    const timerRef = useRef(null);

    // Refs to avoid stale closures in socket listeners
    const gameRoomRef = useRef(gameRoom);
    gameRoomRef.current = gameRoom;
    const userRef = useRef(user);
    userRef.current = user;
    const usernameRef = useRef(username);
    usernameRef.current = username;



    // Room-code countdown (3 min). The server also cancels on its own if the code never arrives.
    const hasRoom = Boolean(gameRoom);
    const codeShared = Boolean(gameRoom?.codeShared);
    const cancelMatchRef = useRef(null);
    useEffect(() => {
        if (timerRef.current) {
            clearInterval(timerRef.current);
            timerRef.current = null;
        }
        setRoomCodeTimer(180);
        if (!(showRoomInput && hasRoom && !codeShared)) return undefined;

        timerRef.current = setInterval(() => {
            setRoomCodeTimer(prev => {
                if (prev <= 1) {
                    clearInterval(timerRef.current);
                    timerRef.current = null;
                    cancelMatchRef.current?.();
                    return 0;
                }
                return prev - 1;
            });
        }, 1000);
        return () => {
            if (timerRef.current) {
                clearInterval(timerRef.current);
                timerRef.current = null;
            }
        };
    }, [showRoomInput, hasRoom, codeShared]);

    // Remove real battles after 10 minutes
    useEffect(() => {
        const interval = setInterval(() => {
            const now = Date.now();
            setRealBattles(prev => prev.filter(battle => (now - battle.receivedAt) < 10 * 60 * 1000));
        }, 60 * 1000);
        return () => clearInterval(interval);
    }, []);
    // For rendering, always combine fake and real battles in the JSX directly
    const [isCreatingBattle, setIsCreatingBattle] = useState(false);
    const [isJoiningBattle, setIsJoiningBattle] = useState(false);
    const [joiningBattleId, setJoiningBattleId] = useState(null);
    
    const socketRef = useRef(null);
    const navigate = useNavigate();

    useEffect(() => {
        let isMounted = true;
        let authSubscription = null;
        let refreshAttempted = false;
        let latestAccessToken = null;
        let signedOut = false;

        // Get current user, session token, and initialize authenticated Socket.IO connection
        const initAuthAndSocket = async () => {
            const { data: { session }, error: sessionError } = await supabase.auth.getSession();
            if (sessionError) {
                console.error('Error fetching Supabase session:', sessionError);
            }

            const { data: { user } } = await supabase.auth.getUser();
            if (!isMounted) return;

            if (user) {
                setUser(user);
                console.log('Current user set:', user.id);
                
                // Get username from profiles with self-healing fallback
                let { data, error } = await supabase
                    .from('profiles')
                    .select('username')
                    .eq('id', user.id)
                    .maybeSingle();
                
                if (error) {
                    console.error('Error fetching profile:', error);
                } else if (!data) {
                    // Profile is missing, self-heal it
                    const randomUsername = 'user' + Math.floor(100000 + Math.random() * 900000);
                    const { data: newProfile, error: createError } = await supabase
                        .from('profiles')
                        .insert([{ id: user.id, username: randomUsername }])
                        .select('username')
                        .single();
                    
                    if (!createError && newProfile) {
                        setUsername(newProfile.username);
                        console.log('Username created and set:', newProfile.username);
                    }
                } else {
                    setUsername(data.username);
                    console.log('Username set:', data.username);
                }
            }

            const initialToken = latestAccessToken || session?.access_token;
            if (!isMounted || signedOut || !initialToken) {
                console.warn('No active Supabase access token; skipping Socket.IO connection.');
                return;
            }

            // Initialize Socket.IO connection with Supabase access token
            console.log('Connecting to socket server:', import.meta.env.VITE_BACKEND_URL);
            socketRef.current = io(import.meta.env.VITE_BACKEND_URL, {
                auth: {
                    token: initialToken
                }
            });

            // Connection status listeners
            socketRef.current.on('connect', () => {
                refreshAttempted = false;
                console.log('Socket connected successfully! ID:', socketRef.current.id);
                setConnState('connected');
                // Load the lobby lists on every (re)connect; afterwards the server pushes updates.
                socketRef.current.emit('getOpenBattles');
                socketRef.current.emit('getRunningBattles');

                // If user has an active roomCode, automatically request authoritative snapshot
                if (gameRoomRef.current?.roomCode) {
                    setIsReconnecting(true);
                    socketRef.current.emit('rejoinRoom', {
                        roomCode: gameRoomRef.current.roomCode
                    });
                }
            });

            socketRef.current.on('disconnect', () => {
                setConnState('reconnecting');
                setQueueing(false); // the server drops queued players on disconnect
                if (gameRoomRef.current?.roomCode) {
                    setIsReconnecting(true);
                }
            });

            socketRef.current.on('connect_error', async (err) => {
                console.error('Socket connection error:', err);
                setConnState('offline');
                const isAuthError = err?.message?.toLowerCase().includes('authentication');

                if (isAuthError && !refreshAttempted) {
                    refreshAttempted = true;
                    const { data: refreshData, error: refreshError } = await supabase.auth.refreshSession();
                    const freshToken = refreshData?.session?.access_token;

                    if (!refreshError && freshToken && socketRef.current) {
                        socketRef.current.auth = { token: freshToken };
                        socketRef.current.connect();
                        return;
                    }

                    // Do not silently reconnect with a stale or expired token
                    if (socketRef.current) {
                        socketRef.current.disconnect();
                    }
                    toast.error('Session expired. Please sign in again.');
                    return;
                }

                if (isAuthError && socketRef.current) {
                    socketRef.current.disconnect();
                }
                toast.error(`Connection error: ${err.message}`);
            });

        socketRef.current.on('matchCancelled', handleMatchCancelled);
        socketRef.current.on('runningBattlesUpdate', handleRunningBattlesUpdate);

        // Original matchmaking event listeners
        socketRef.current.on('waitingForMatch', (data) => {
            setMatchStatus(data.message);
            setQueueing(true);
        });

        socketRef.current.on('matchmakingLeft', () => {
            setQueueing(false);
        });

        socketRef.current.on('matchmakingError', (data) => {
            setQueueing(false);
            toast.error(data?.message || 'Could not start quick match.');
        });
        
        socketRef.current.on('roomCreated', (data) => {
            setMatchStatus(data.message);
            toast.info(data.message);
            setGameRoom(prev => ({
                ...prev,
                roomCode: data.roomCode,
                betAmount: prev.betAmount
            }));
        });
        
        // New battle system event listeners
        socketRef.current.on('openBattlesUpdate', (data) => {
            setOpenBattles(data.openBattles || []);
        });
        
        socketRef.current.on('battleCreated', () => {
            toast.success('Battle created successfully!');
            setIsCreatingBattle(false);
            setBattleAmount('');
            setBattleComment('');
        });
        
        socketRef.current.on('battleMatched', (data) => {
            toast.success('Match found!');
            setIsJoiningBattle(false);
            setJoiningBattleId(null);
            setQueueing(false);
            setQuickOpen(false);
            setJoinTarget(null);
            
            // Set game room with battle data to start room code exchange process
            const battle = data.battle;
            
            // Debug battle data
            console.log('BATTLE MATCHED DATA:', battle);
            console.log('Current user ID:', userRef.current?.id);
            console.log('Opponent ID:', battle.opponent?.userId);
            console.log('Viewer Role:', battle.viewerRole);
            console.log('Is Room Code Creator?', battle.isRoomCodeCreator);
            
            // Use the viewerRole from the server to determine if player is creator
            const isPlayerCreator = battle.viewerRole === 'creator';
            // Use isRoomCodeCreator to determine who should create the room code
            const isRoomCodeCreator = battle.isRoomCodeCreator === true;
            
            console.log('Is player creator?', isPlayerCreator);
            console.log('Is room code creator?', isRoomCodeCreator);
            
            // The opponent is already correctly set by the server
            const opponent = battle.opponent;
            console.log('Opponent is:', opponent);
            
            // Verify opponent is not the same as current user
            if (opponent.userId === userRef.current?.id) {
                console.error('ERROR: Opponent is the same as current user!');
                toast.error('Error: Opponent data is incorrect');
                return;
            }
            
            console.log('Setting game room with opponent:', opponent);
            
            const gameRoomObj = {
                roomCode: '',
                betAmount: battle.entryFee,
                opponent: opponent,
                codeShared: false, // Track if code has been shared yet
                battleId: battle.id, // Store battle ID for reference
                isRoomCodeCreator: isRoomCodeCreator // Store who should create the room code
            };
            setGameRoom(gameRoomObj);
            localStorage.setItem('matchedGameRoom', JSON.stringify(gameRoomObj));
            
            setShowRoomInput(true);
            setMatchStatus('You have been matched!'); // Show status immediately
            
            if (isRoomCodeCreator) {
                toast.info('Create a room in Ludo King app and share the code');
            } else {
                toast.info('Wait for your opponent to create and share a room code');
            }
        });
        
        socketRef.current.on('battleDeleted', () => {
            toast.info('Battle deleted');
        });
        
        socketRef.current.on('battleError', (data) => {
            toast.error(data.message);
            setIsCreatingBattle(false);
            setIsJoiningBattle(false);
            setJoiningBattleId(null);
        });
        
        // Handle the new direct ready status updates (using refs to avoid stale closures)
        socketRef.current.on('directReadyUpdate', (data) => {
            console.log('Received directReadyUpdate:', data);
            const activeRoom = gameRoomRef.current;
            const activeUser = userRef.current;

            // Only process if this update is for our current room
            if (activeRoom && data.roomCode === activeRoom.roomCode && activeUser) {
                console.log('Processing direct ready update for room:', data.roomCode);

                // Determine which player is the current user and which is the opponent
                let currentPlayerInfo, opponentInfo;

                if (data.currentPlayer.userId === activeUser.id) {
                    currentPlayerInfo = data.currentPlayer;
                    opponentInfo = data.opponent;
                    console.log('Current user is the player who just updated ready status');
                } else if (data.opponent.userId === activeUser.id) {
                    currentPlayerInfo = data.opponent;
                    opponentInfo = data.currentPlayer;
                    console.log('Current user is the opponent of the player who just updated ready status');
                } else {
                    console.log('Could not identify current user in the update data');
                    return; // Skip processing if we can't identify the current user
                }
                
                // Update the ready status for both players
                console.log('Setting isReady to:', currentPlayerInfo.isReady);
                setIsReady(currentPlayerInfo.isReady);
                
                console.log('Setting opponentReady to:', opponentInfo.isReady);
                setOpponentReady(opponentInfo.isReady);
                
                // Tell this player when their opponent has just pressed Ready (not on our own press).
                const opponentJustReadied = data.currentPlayer.userId !== activeUser.id;
                if (opponentJustReadied && opponentInfo.isReady && !data.allPlayersReady) {
                    toast.info(`${opponentInfo.username} is ready!`, {
                        position: 'top-center',
                        autoClose: 3000
                    });
                }
                
                // Update the game room with the latest info
                setGameRoom(prevGameRoom => {
                    const updated = {
                        ...prevGameRoom,
                        opponent: {
                            ...prevGameRoom.opponent,
                            userId: opponentInfo.userId,
                            username: opponentInfo.username,
                            isReady: opponentInfo.isReady
                        },
                        allPlayersReady: data.allPlayersReady,
                        lastReadyUpdate: new Date().getTime() // Add a timestamp to force re-render
                    };
                    localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
                    return updated;
                });
                
            }
        });
        
        socketRef.current.on('gameStart', (data) => {
            console.log('Game starting with data:', data);
            console.log('Current gameRoom state:', gameRoomRef.current);
            console.log('Current user:', userRef.current?.id, usernameRef.current);
            
            // Force both players to be ready in the UI
            setIsReady(true);
            setOpponentReady(true);
            
            setMatchStatus('Both players ready! Redirecting to match verification...');
            toast.dismiss();
            toast.success('Both players ready! Please verify your match result.');
            // Entry fees were just taken; update the balance shown in the header.
            refreshWalletRef.current?.();
            
            // Ensure bet amount is a number
            let betAmount = parseInt(data.betAmount);
            if (isNaN(betAmount) && gameRoomRef.current) {
                betAmount = parseInt(gameRoomRef.current.betAmount);
            }
            if (isNaN(betAmount)) {
                betAmount = 0;
            }
            
            console.log('Using bet amount for game info:', betAmount);
            
            // Get the latest game room data
            const gameInfo = {
                roomCode: data.roomCode || gameRoomRef.current?.roomCode,
                betAmount: betAmount,
                opponent: data.opponent?.username || gameRoomRef.current?.opponent?.username,
                timestamp: new Date().toISOString()
            };
            
            console.log('Storing game info:', gameInfo);
            localStorage.setItem('lastGameInfo', JSON.stringify(gameInfo));

            // Navigate to match verification page after a short delay (guarded against duplicates)
            console.log('Starting navigation timeout...');
            setTimeout(() => {
                if (hasNavigatedRef.current) return;
                hasNavigatedRef.current = true;
                console.log('Executing navigation to match verification...');
                // The room is done with; don't reopen it next time the lobby loads.
                localStorage.removeItem('matchedGameRoom');
                navigate('/match-verification');
            }, 2000);
        });
        
        socketRef.current.on('roomError', (data) => {
            toast.error(data.message);
        });
        
        socketRef.current.on('roomSnapshot', (snapshot) => {
            console.log('Received authoritative roomSnapshot:', snapshot);
            setIsReconnecting(false);

            const restoredRoom = {
                ...(gameRoomRef.current || {}),
                roomCode: snapshot.roomCode,
                battleId: snapshot.battleId || gameRoomRef.current?.battleId,
                betAmount: snapshot.betAmount,
                status: snapshot.status,
                version: snapshot.version,
                codeShared: Boolean(snapshot.roomCode),
                isRoomCodeCreator: Boolean(snapshot.you?.isCreator),
                opponent: snapshot.opponent ? {
                    userId: snapshot.opponent.userId,
                    username: snapshot.opponent.username,
                    isReady: Boolean(snapshot.opponent.ready)
                } : gameRoomRef.current?.opponent,
                players: snapshot.players
            };

            setGameRoom(restoredRoom);
            localStorage.setItem('matchedGameRoom', JSON.stringify(restoredRoom));
            setRoomCode(snapshot.roomCode);
            setIsReady(Boolean(snapshot.you?.ready));
            setOpponentReady(Boolean(snapshot.opponent?.ready));
            setShowRoomInput(true);

            if (snapshot.opponent?.disconnected) {
                setOpponentDisconnectedInfo({
                    username: snapshot.opponent.username,
                    reconnectDeadline: snapshot.opponent.reconnectDeadline
                });
                setMatchStatus(`${snapshot.opponent.username || 'Opponent'} disconnected. Waiting up to 30s to reconnect...`);
            } else {
                setOpponentDisconnectedInfo(null);
                setMatchStatus('Reconnected to room.');
            }
            toast.success('Reconnected to room!');
        });

        socketRef.current.on('opponentDisconnected', (data) => {
            setOpponentDisconnectedInfo({
                username: data.username,
                reconnectDeadline: data.reconnectDeadline
            });
            setMatchStatus(data.message || `${data.username || 'Opponent'} disconnected. Waiting up to 30s...`);
            toast.warning(data.message || 'Opponent disconnected. Waiting 30s for reconnection...');
        });

        socketRef.current.on('opponentReconnected', (data) => {
            setOpponentDisconnectedInfo(null);
            setMatchStatus(data.message || 'Opponent reconnected!');
            toast.success(data.message || 'Opponent reconnected!');
        });

        socketRef.current.on('roomAbandoned', (data) => {
            setIsReconnecting(false);
            setOpponentDisconnectedInfo(null);
            setMatchStatus(data.message || 'Match abandoned after disconnect grace period expired.');
            toast.error(data.message || 'Match abandoned after 30s grace period expired.');
            localStorage.removeItem('matchedGameRoom');
            setGameRoom(null);
            setIsReady(false);
            setOpponentReady(false);
            setShowRoomInput(false);
            setRoomCode('');
        });

        socketRef.current.on('rejoinError', (data) => {
            setIsReconnecting(false);
            if (data.reason === 'ROOM_NOT_FOUND' || data.reason === 'ROOM_CLOSED' || data.reason === 'NOT_A_MEMBER') {
                localStorage.removeItem('matchedGameRoom');
                setGameRoom(null);
                setShowRoomInput(false);
            }
            toast.error(data.message || 'Could not rejoin room.');
        });

        // Listen for roomCodeAvailable (opponent receives room code in real-time)
        socketRef.current.on('roomCodeAvailable', (data) => {
            console.log('Received roomCodeAvailable:', data);
            setRoomCode(data.roomCode);
            setGameRoom(prev => {
                if (!prev) return null;
                const updated = {
                    ...prev,
                    roomCode: data.roomCode,
                    codeShared: true // Mark that code has been shared
                };
                localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
                return updated;
            });
            setShowRoomInput(true);
            setMatchStatus('Room code received. Join this room in Ludo King app, then click Ready.');
            toast.success('Room code received! Join this room in Ludo King app, then click I\'M READY.');
        });
        };

        initAuthAndSocket();

        const { data: authListener } = supabase.auth.onAuthStateChange((event, nextSession) => {
            if (event === 'SIGNED_OUT' || !nextSession?.access_token) {
                signedOut = true;
                latestAccessToken = null;
                if (socketRef.current) {
                    socketRef.current.disconnect();
                }
                return;
            }
            signedOut = false;
            latestAccessToken = nextSession.access_token;
            if (!socketRef.current) return;
            socketRef.current.auth = { token: nextSession.access_token };
            if (!socketRef.current.connected) {
                socketRef.current.connect();
            }
        });
        authSubscription = authListener?.subscription || null;
        
        // Cleanup on unmount
        return () => {
            isMounted = false;
            if (authSubscription) {
                authSubscription.unsubscribe();
            }
            if (socketRef.current) {
                console.log('Disconnecting socket...');
                socketRef.current.removeAllListeners();
                socketRef.current.disconnect();
                socketRef.current = null;
            }
        };
    }, [navigate]);

    // Battle system functions
    const handleCreateBattle = () => {
        if (!user) {
            toast.error('Please sign in to create a battle');
            return;
        }
        
        if (!battleAmount || isNaN(battleAmount) || parseInt(battleAmount) < RULES.minBattle) {
            toast.error(`Minimum amount to create a battle is ₹${RULES.minBattle}`);
            return;
        }
        
        const entryFee = parseInt(battleAmount);
        
        if (entryFee > (walletBalance || 0)) {
            toast.error('Insufficient wallet balance');
            return;
        }
        
        setIsCreatingBattle(true);
        socketRef.current.emit('createBattle', {
            username,
            entryFee,
            comment: battleComment
        });
    };
    
    const handleJoinBattle = (battleId) => {
        if (!user) {
            toast.error('Please sign in to join a battle');
            return;
        }
        
        setIsJoiningBattle(true);
        setJoiningBattleId(battleId);
        socketRef.current.emit('joinBattle', { battleId, username });
    };
    
    const handleDeleteBattle = (battleId) => {
        if (!user) {
            toast.error('Please sign in to delete a battle');
            return;
        }
        
        socketRef.current.emit('deleteBattle', { battleId });
    };

    const handleReady = () => {
        if (!gameRoom || !gameRoom.roomCode) return;
        
        console.log('Sending playerReady event with roomCode:', gameRoom.roomCode);
        setIsReady(true);
        socketRef.current.emit('playerReady', { roomCode: gameRoom.roomCode });
    };

    // Cancel match handler
    const handleCancelMatch = () => {
        if (!gameRoom) return;
        // Emit cancelMatch event with battleId or roomCode, depending on what is available
        socketRef.current.emit('cancelMatch', { battleId: gameRoom.battleId });
        // Local UI update: close modal and reset state
        localStorage.removeItem('matchedGameRoom');
        setShowRoomInput(false);
        setGameRoom(null);
        setRoomCode('');
        setMatchStatus('Match cancelled.');
        // The server's matchCancelled event shows the message to both players.
    };
    
    cancelMatchRef.current = handleCancelMatch;

    const createRoomCode = () => {
        if (!gameRoom || !user || !roomCode) return;
        const normalizedCode = roomCode.trim().toUpperCase();
        // The server reads the stake and both players from the stored battle.
        socketRef.current.emit('createRoomCode', { battleId: gameRoom.battleId, roomCode: normalizedCode });
        setGameRoom(prev => {
            if (!prev) return null;
            const updated = { ...prev, roomCode: normalizedCode, codeShared: true };
            localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
            return updated;
        });
    };

    // ---------------- Quick match ----------------
    const closeQuick = () => {
        setQuickOpen(false);
        if (searchParams.get('quick')) {
            searchParams.delete('quick');
            setSearchParams(searchParams, { replace: true });
        }
    };

    // The Play tab navigates here with ?quick=1 — reopen the sheet even when already on the lobby.
    useEffect(() => {
        if (searchParams.get('quick') === '1') setQuickOpen(true);
    }, [searchParams]);

    const handleQuickMatch = () => {
        const stake = Number(quickStake);
        if (!Number.isInteger(stake) || stake < RULES.minBattle) {
            toast.error(`Minimum stake is ₹${RULES.minBattle}`);
            return;
        }
        if (stake > (walletBalance || 0)) {
            toast.error('Insufficient wallet balance. Add money to play.');
            return;
        }
        if (!socketRef.current?.connected) {
            toast.error('Not connected to the game server yet. Try again in a moment.');
            return;
        }
        localStorage.setItem(LAST_STAKE_KEY, String(stake));
        setQueueing(true);
        socketRef.current.emit('joinMatchmaking', { username, betAmount: stake });
    };

    const handleLeaveQueue = () => {
        socketRef.current?.emit('leaveMatchmaking');
        setQueueing(false);
    };

    // ---------------- Derived lobby data ----------------
    const myBattle = openBattles.find((b) => b.creator?.userId === user?.id);
    const filterFn = STAKE_FILTERS.find((f) => f.key === stakeFilter).test;
    const visibleBattles = openBattles
        .filter((b) => b.creator?.userId !== user?.id)
        .filter((b) => filterFn(Number(b.entryFee)));

    const liveBattles = useMemo(() => realBattles.filter((battle) =>
        battle.creator?.username &&
        battle.opponent?.username &&
        battle.creator.username !== 'Unknown' &&
        battle.opponent.username !== 'Unknown' &&
        battle.entryFee > 0 &&
        battle.prize > 0
    ), [realBattles]);

    const roomVisible = Boolean(gameRoom && (showRoomInput || (gameRoom.roomCode && (isReady || opponentReady))));

    const confirmJoin = () => {
        if (!joinTarget) return;
        handleJoinBattle(joinTarget.id);
    };

    return (
        <>
            <CreateBattleCard
                amount={battleAmount}
                onAmount={setBattleAmount}
                comment={battleComment}
                onComment={setBattleComment}
                balance={walletBalance}
                connState={connState}
                creating={isCreatingBattle}
                hasOpenBattle={Boolean(myBattle)}
                onCreate={handleCreateBattle}
            />

            <div className="sec">
                <h2>Open battles <span className="count">{openBattles.length}</span></h2>
            </div>
            {openBattles.length > 0 && (
                <div className="chips scroll" style={{ marginBottom: 10 }}>
                    {STAKE_FILTERS.map((f) => (
                        <button key={f.key} className={`chip ${stakeFilter === f.key ? 'on' : ''}`} onClick={() => setStakeFilter(f.key)}>{f.label}</button>
                    ))}
                </div>
            )}

            {myBattle && (
                <BattleRow battle={myBattle} mine onDelete={() => handleDeleteBattle(myBattle.id)} />
            )}

            {openBattles.length === 0 ? (
                <EmptyState icon={<LuSwords />} title="No open battles right now">
                    Set a stake above and be the first. Players usually join within a minute.
                </EmptyState>
            ) : visibleBattles.length === 0 ? (
                !myBattle && <p className="small muted center mt12">No battles in this range. Try another filter.</p>
            ) : (
                <div className="battle-list">
                    {visibleBattles.map((battle) => (
                        <BattleRow
                            key={battle.id}
                            battle={battle}
                            joining={isJoiningBattle && joiningBattleId === battle.id}
                            disabled={isJoiningBattle}
                            onJoin={() => setJoinTarget(battle)}
                        />
                    ))}
                </div>
            )}

            <div className="sec">
                <h2><span className="badge ok" style={{ padding: '3px 6px' }}><span className="pulse" /></span>Live battles <span className="count">{liveBattles.length}</span></h2>
            </div>
            {liveBattles.length === 0 ? (
                <p className="small muted">No battles in progress yet.</p>
            ) : (
                liveBattles.map((battle) => <LiveRow key={battle.id} battle={battle} />)
            )}

            <JoinBattleSheet
                battle={joinTarget}
                username={username}
                balance={walletBalance}
                joining={isJoiningBattle}
                onConfirm={confirmJoin}
                onClose={() => { if (!isJoiningBattle) setJoinTarget(null); }}
            />

            <QuickMatchSheet
                open={quickOpen && !roomVisible}
                stake={quickStake}
                onStake={setQuickStake}
                balance={walletBalance}
                queueing={queueing}
                connected={connState === 'connected'}
                onStart={handleQuickMatch}
                onLeave={handleLeaveQueue}
                onClose={() => { if (queueing) handleLeaveQueue(); closeQuick(); }}
            />

            {roomVisible && (
                <MatchRoom
                    gameRoom={gameRoom}
                    username={username}
                    roomCode={roomCode}
                    onRoomCode={setRoomCode}
                    isReady={isReady}
                    opponentReady={opponentReady}
                    timer={roomCodeTimer}
                    matchStatus={matchStatus}
                    isReconnecting={isReconnecting}
                    opponentDisconnectedInfo={opponentDisconnectedInfo}
                    onShareCode={createRoomCode}
                    onReady={handleReady}
                    onCancel={handleCancelMatch}
                />
            )}
        </>
    );
};

export default PlayGames;
