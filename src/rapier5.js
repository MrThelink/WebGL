import './style.css';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {HDRLoader} from 'three/addons/loaders/HDRLoader.js';
import {RapierPhysics} from 'three/addons/physics/RapierPhysics.js';
import {RapierHelper} from 'three/addons/helpers/RapierHelper.js';
import {VRButton} from 'three/addons/webxr/VRButton.js';
import {XRControllerModelFactory} from 'three/addons/webxr/XRControllerModelFactory.js';

const THROW_MULTIPLIER = 3;
const MAX_THROW_SPEED = 12;
const GRAB_DISTANCE = 8;
const TELEPORT_DISTANCE = 25;

// Mesh names from Blender allowed for teleportation
const FLOOR_NAMES = ['Grid', 'Landscape'];

let scene, camera, renderer, controls;
let physics, physicsHelper;
let controller1, controller2;
let controllerGrip1, controllerGrip2;
let baseReferenceSpace;
let marker;
let lastTime;

const raycaster = new THREE.Raycaster();
const group = new THREE.Group();
const teleportgroup = new THREE.Group();

init();

async function init() {
  // Scene and groups
  scene = new THREE.Scene();
  scene.add(group);
  scene.add(teleportgroup);

  // Camera (metric scale)
  const aspect = window.innerWidth / window.innerHeight;
  camera = new THREE.PerspectiveCamera(60, aspect, 0.1, 500);
  camera.position.set(0, 3.5, 16);

  // Renderer
  renderer = new THREE.WebGLRenderer({antialias: true});
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  document.body.appendChild(renderer.domElement);

  // Desktop controls
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(0, 1.5, 0);
  controls.update();

  // Axis helper (5 meters)
  scene.add(new THREE.AxesHelper(5));

  // Directional light for shadows
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.8);
  dirLight.position.set(25, 35, 15);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.normalBias = 0.05;
  dirLight.shadow.camera.near = 0.5;
  dirLight.shadow.camera.far = 100;
  dirLight.shadow.camera.left = -30;
  dirLight.shadow.camera.right = 30;
  dirLight.shadow.camera.top = 30;
  dirLight.shadow.camera.bottom = -30;
  scene.add(dirLight);

  // Load HDR environment map
  const base = import.meta.env.BASE_URL;
  const hdrLoader = new HDRLoader();
  hdrLoader.load(`${base}textures/env.hdr`, (texture) => {
    texture.mapping = THREE.EquirectangularReflectionMapping;
    scene.background = texture;
    scene.environment = texture;
  });

  // Initialize Rapier physics
  physics = await RapierPhysics();

  // Load Blender landscape as static floor and colliders
  await loadLandscape(`${base}models/landscape.glb`);

  // Teleport marker ring
  marker = new THREE.Mesh(
    new THREE.RingGeometry(0.25, 0.35, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x00ff88,
      side: THREE.DoubleSide,
    }),
  );
  marker.visible = false;
  scene.add(marker);

  // Spawn interactive tower and throwing balls
  createPhysicsObjects();

  // Physics debug helper (set visible = true to inspect colliders)
  physicsHelper = new RapierHelper(physics.world);
  physicsHelper.visible = false;
  scene.add(physicsHelper);

  initVR();

  window.addEventListener('resize', onWindowResize);
  renderer.setAnimationLoop(animate);
}

async function loadLandscape(url) {
  const loader = new GLTFLoader();

  try {
    const gltf = await loader.loadAsync(url);
    const model = gltf.scene;
    scene.add(model);
    model.updateWorldMatrix(true, true);

    const floorMeshes = [];

    model.traverse((child) => {
      if (!child.isMesh) return;

      child.castShadow = true;
      child.receiveShadow = true;
      if (child.material) {
        child.material.side = THREE.DoubleSide;
      }

      // Create static physics collider in world space
      const geometry = child.geometry.clone();
      geometry.applyMatrix4(child.matrixWorld);
      const collider = new THREE.Mesh(geometry);
      physics.addMesh(collider, 0);

      if (FLOOR_NAMES.includes(child.name)) {
        floorMeshes.push(child);
      }
    });

    // Move only terrain meshes into teleportgroup
    for (const floorMesh of floorMeshes) {
      teleportgroup.attach(floorMesh);
    }

    // Fallback if custom floor mesh has a different name
    if (teleportgroup.children.length === 0) {
      teleportgroup.attach(model);
    }
  } catch (error) {
    console.error('Error loading landscape:', error);
  }
}

function createPhysicsObjects() {
  // Stack of blocks (target tower)
  const towerX = -4.5;
  const towerZ = -4.0;
  const colors = [0xe74c3c, 0x3498db, 0x2ecc71, 0xf1c40f, 0x9b59b6];

  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3 - row; col++) {
      const x = towerX + (col - (2 - row) / 2) * 0.65;
      const y = 2.0 + row * 0.6;
      const color = colors[(row * 3 + col) % colors.length];
      addBox(new THREE.Vector3(x, y, towerZ), color);
    }
  }

  // Throwing balls nearby
  addBall(new THREE.Vector3(-1.0, 2.5, -2.5), 0xff8800, 0.3, 1.2, 0.8);
  addBall(new THREE.Vector3(0.0, 2.5, -2.5), 0x00ccff, 0.3, 1.0, 0.7);
  addBall(new THREE.Vector3(1.0, 2.5, -2.5), 0xff3388, 0.25, 0.8, 0.9);
}

function addBox(position, color) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.55, 0.55),
    new THREE.MeshStandardMaterial({color, roughness: 0.6}),
  );
  mesh.position.copy(position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.mass = 1;
  mesh.userData.restitution = 0.2;
  group.add(mesh);
  physics.addMesh(mesh, mesh.userData.mass, mesh.userData.restitution);
}

function addBall(position, color, radius, mass, restitution) {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 24, 16),
    new THREE.MeshStandardMaterial({color, roughness: 0.3, metalness: 0.2}),
  );
  mesh.position.copy(position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.mass = mass;
  mesh.userData.restitution = restitution;
  group.add(mesh);
  physics.addMesh(mesh, mass, restitution);
}

function initVR() {
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');
  document.body.appendChild(VRButton.createButton(renderer));

  renderer.xr.addEventListener('sessionstart', () => {
    baseReferenceSpace = renderer.xr.getReferenceSpace();
    resetVelocity(controller1);
    resetVelocity(controller2);
    lastTime = undefined;
  });

  renderer.xr.addEventListener('sessionend', () => {
    resetVelocity(controller1);
    resetVelocity(controller2);
    lastTime = undefined;
    releaseObject(controller1, false);
    releaseObject(controller2, false);
    marker.visible = false;
  });

  const controllerModelFactory = new XRControllerModelFactory();

  controller1 = setupController(0, controllerModelFactory);
  controller2 = setupController(1, controllerModelFactory);
}

function setupController(index, factory) {
  const controller = renderer.xr.getController(index);
  controller.addEventListener('selectstart', onSelectStart);
  controller.addEventListener('selectend', onSelectEnd);
  controller.addEventListener('squeezestart', onSqueezeStart);
  controller.addEventListener('squeezeend', onSqueezeEnd);
  controller.addEventListener('disconnected', () => {
    resetVelocity(controller);
    releaseObject(controller, false);
  });

  // Laser pointer line
  const lineGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -1),
  ]);
  const line = new THREE.Line(lineGeo);
  line.name = 'line';
  line.scale.z = 5;
  controller.add(line);
  scene.add(controller);

  // Controller 3D model
  const grip = renderer.xr.getControllerGrip(index);
  grip.add(factory.createControllerModel(grip));
  scene.add(grip);

  if (index === 0) controllerGrip1 = grip;
  if (index === 1) controllerGrip2 = grip;

  return controller;
}

function onSelectStart(event) {
  const controller = event.target;
  const hovered = controller.userData.hovered;

  if (hovered) {
    clearHighlight(controller);
    hovered.material.emissive.b = 1;
    physics.removeMesh(hovered);
    controller.attach(hovered);
    controller.userData.selected = hovered;
  } else if (controller.userData.teleportPoint) {
    controller.userData.isTeleporting = true;
  }
}

function onSelectEnd(event) {
  const controller = event.target;

  if (controller.userData.selected) {
    releaseObject(controller, true);
  } else if (controller.userData.isTeleporting) {
    if (controller.userData.teleportPoint) {
      teleportTo(controller.userData.teleportPoint);
    }
    controller.userData.isTeleporting = false;
  }
}

function onSqueezeStart(event) {
  const controller = event.target;
  if (controller.userData.teleportPoint) {
    controller.userData.isTeleporting = true;
  }
}

function onSqueezeEnd(event) {
  const controller = event.target;
  if (controller.userData.isTeleporting) {
    if (controller.userData.teleportPoint) {
      teleportTo(controller.userData.teleportPoint);
    }
    controller.userData.isTeleporting = false;
  }
}

function releaseObject(controller, shouldThrow) {
  const object = controller.userData.selected;
  if (!object) return;

  object.material.emissive.b = 0;
  group.attach(object);
  physics.addMesh(object, object.userData.mass, object.userData.restitution);

  if (shouldThrow && controller.userData.velocity) {
    const throwVelocity = controller.userData.velocity
      .clone()
      .multiplyScalar(THROW_MULTIPLIER)
      .clampLength(0, MAX_THROW_SPEED);
    physics.setMeshVelocity(object, throwVelocity);
  }

  controller.userData.selected = undefined;
}

function teleportTo(point) {
  if (!baseReferenceSpace) return;

  const offsetPosition = {
    x: -point.x,
    y: -point.y,
    z: -point.z,
    w: 1,
  };
  const offsetRotation = new THREE.Quaternion();
  const transform = new XRRigidTransform(offsetPosition, offsetRotation);
  const teleportSpaceOffset =
    baseReferenceSpace.getOffsetReferenceSpace(transform);

  renderer.xr.setReferenceSpace(teleportSpaceOffset);

  // Reset velocity so held objects do not fly away after teleport
  resetVelocity(controller1);
  resetVelocity(controller2);
}

function clearHighlight(controller) {
  const prev = controller.userData.hovered;
  if (prev && prev.material && prev.material.emissive) {
    prev.material.emissive.r = 0;
  }
  controller.userData.hovered = null;
}

function updateControllerInteraction(controller) {
  const line = controller.getObjectByName('line');
  clearHighlight(controller);
  controller.userData.teleportPoint = null;

  if (controller.userData.selected) {
    line.scale.z = 1;
    return;
  }

  // 1. Check grabbable physics objects
  raycaster.far = GRAB_DISTANCE;
  raycaster.setFromXRController(controller);
  const grabHits = raycaster.intersectObjects(group.children, false);

  if (grabHits.length > 0) {
    const object = grabHits[0].object;
    object.material.emissive.r = 1;
    controller.userData.hovered = object;
    line.scale.z = grabHits[0].distance;
    return;
  }

  // 2. Check allowed teleport surface (terrain)
  raycaster.far = TELEPORT_DISTANCE;
  raycaster.setFromXRController(controller);
  const floorHits = raycaster.intersectObjects(teleportgroup.children, true);

  if (floorHits.length > 0) {
    controller.userData.teleportPoint = floorHits[0].point.clone();
    line.scale.z = floorHits[0].distance;
  } else {
    line.scale.z = 5;
  }
}

function resetVelocity(controller) {
  if (!controller) return;
  delete controller.userData.prevPos;
  controller.userData.velocity?.set(0, 0, 0);
}

function updateControllerVelocity(controller, deltaSeconds) {
  if (!controller.visible) {
    resetVelocity(controller);
    return;
  }

  const position = controller.getWorldPosition(new THREE.Vector3());
  const data = controller.userData;

  if (!data.velocity) data.velocity = new THREE.Vector3();

  if (data.prevPos && deltaSeconds > 0 && deltaSeconds < 0.15) {
    data.velocity.copy(position).sub(data.prevPos).divideScalar(deltaSeconds);
  } else {
    data.velocity.set(0, 0, 0);
  }

  data.prevPos = position;
}

function animate(time) {
  if (physicsHelper.visible) {
    physicsHelper.update();
  }

  const deltaSeconds = lastTime === undefined ? 0 : (time - lastTime) / 1000;
  lastTime = time;

  if (renderer.xr.isPresenting) {
    updateControllerVelocity(controller1, deltaSeconds);
    updateControllerVelocity(controller2, deltaSeconds);
    updateControllerInteraction(controller1);
    updateControllerInteraction(controller2);

    // Show marker only on valid terrain surface
    const point =
      controller2.userData.teleportPoint || controller1.userData.teleportPoint;
    if (point) {
      marker.position.set(point.x, point.y + 0.02, point.z);
      marker.visible = true;
    } else {
      marker.visible = false;
    }
  } else {
    marker.visible = false;
    controls.update();
  }

  renderer.render(scene, camera);
}

function onWindowResize() {
  if (renderer.xr.isPresenting) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}
